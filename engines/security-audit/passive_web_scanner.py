"""Strictly Passive, Non-Exploitative Live Website Posture & Perimeter Scanner.

SAFETY & NON-EXPLOITATION CONTRACT:
- Issues ONLY read-only GET requests with a strict request budget (default <= 15).
- NEVER sends injection payloads, fuzzing inputs, brute-force guesses, directory
  enumeration probes, or state-changing HTTP methods (POST/PUT/PATCH/DELETE).
- Inspects only publicly observable posture: TLS/certificates, HTTP->HTTPS redirect,
  OWASP security headers, CSP directives, cookie attributes, passive CORS behavior,
  HTML client-side hygiene (SRI, mixed content, tabnabbing), robots.txt / security.txt,
  and DNS security records (CAA, SPF, DMARC, MTA-STS, DNSSEC, dangling CNAMEs).
"""

from __future__ import annotations

import datetime
import ipaddress
import re
import shutil
import socket
import ssl
import subprocess
import urllib.error
import urllib.parse
import urllib.request
from email.message import Message
from html.parser import HTMLParser
from typing import Dict, List, Optional, Tuple

from models import Finding, PostureCheck, redact_secret

USER_AGENT = "WebsiteSecurityAuditor-Passive/1.0 (Defensive Posture Check)"
DEFAULT_TIMEOUT = 10
MAX_PASSIVE_REQUESTS = 15
MAX_HTML_BYTES = 1_500_000

MULTI_PART_TLDS = {
    "co.uk", "org.uk", "gov.uk", "ac.uk", "com.au", "net.au", "org.au",
    "co.nz", "co.jp", "co.kr", "com.br", "com.mx", "co.in", "com.sg",
    "com.hk", "co.za", "com.tw", "com.tr", "com.ar", "co.il",
}

CLOUD_TAKEOVER_SUFFIXES = (
    ".github.io",
    ".herokuapp.com",
    ".herokudns.com",
    ".s3.amazonaws.com",
    ".s3-website-",
    ".azurewebsites.net",
    ".cloudapp.net",
    ".netlify.app",
    ".vercel-dns.com",
    ".pages.dev",
    ".fly.dev",
    ".pantheonsite.io",
    ".myshopify.com",
    ".ghost.io",
    ".surge.sh",
    ".bitbucket.io",
    ".wpengine.com",
    ".zendesk.com",
    ".fastly.net",
)

SENSITIVE_COOKIE_HINTS = (
    "session", "sess", "sid", "auth", "token", "jwt", "csrf", "xsrf",
    "access", "refresh", "user", "login", "id_token", "next-auth", "__session",
)


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class _PassiveHTMLInspector(HTMLParser):
    """Safely parses static HTML without executing scripts or fetching resources."""

    def __init__(self, page_scheme: str, page_host: str) -> None:
        super().__init__(convert_charrefs=True)
        self.page_scheme = page_scheme.lower()
        self.page_host = page_host.lower()
        self.mixed_content: List[Tuple[str, str]] = []
        self.scripts_without_sri: List[str] = []
        self.styles_without_sri: List[str] = []
        self.unsafe_blank_links: List[str] = []
        self.inline_script_count: int = 0
        self.inline_event_handlers: int = 0
        self.meta_csp: List[str] = []
        self.insecure_forms: List[str] = []
        self.has_password_input: bool = False
        self._in_script: bool = False
        self._current_script_has_src: bool = False
        self._current_script_buf: List[str] = []
        self.source_map_refs: List[str] = []

    def _is_external(self, url: str) -> bool:
        if not url:
            return False
        if url.startswith("//"):
            url = f"{self.page_scheme}:{url}"
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme not in {"http", "https"}:
            return False
        host = (parsed.hostname or "").lower()
        return bool(host and host != self.page_host and not host.endswith("." + self.page_host))

    def handle_starttag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        t = tag.lower()
        attr_map: Dict[str, str] = {}
        for k, v in attrs:
            kl = k.lower()
            attr_map[kl] = v or ""
            if kl.startswith("on") and len(kl) > 2:
                self.inline_event_handlers += 1

        if t == "script":
            self._in_script = True
            src = attr_map.get("src", "").strip()
            self._current_script_has_src = bool(src)
            self._current_script_buf = []
            if src:
                if self.page_scheme == "https" and src.lower().startswith("http://"):
                    self.mixed_content.append(("script", src))
                if self._is_external(src) and not attr_map.get("integrity"):
                    self.scripts_without_sri.append(src)
        elif t == "link":
            rel = attr_map.get("rel", "").lower()
            href = attr_map.get("href", "").strip()
            if href and self.page_scheme == "https" and href.lower().startswith("http://"):
                if any(r in rel for r in ("stylesheet", "preload", "modulepreload")):
                    self.mixed_content.append(("link", href))
            if "stylesheet" in rel and self._is_external(href) and not attr_map.get("integrity"):
                self.styles_without_sri.append(href)
        elif t in {"iframe", "img", "audio", "video", "source", "embed", "object"}:
            src = (attr_map.get("src") or attr_map.get("data") or "").strip()
            if src and self.page_scheme == "https" and src.lower().startswith("http://"):
                self.mixed_content.append((t, src))
        elif t == "a":
            target = attr_map.get("target", "").lower()
            rel_tokens = set(attr_map.get("rel", "").lower().split())
            href = attr_map.get("href", "").strip()
            if target == "_blank" and self._is_external(href) and "noopener" not in rel_tokens:
                self.unsafe_blank_links.append(href)
        elif t == "meta":
            http_equiv = attr_map.get("http-equiv", "").lower()
            if http_equiv == "content-security-policy" and attr_map.get("content"):
                self.meta_csp.append(attr_map["content"])
        elif t == "form":
            action = attr_map.get("action", "").strip()
            if action.lower().startswith("http://"):
                self.insecure_forms.append(action)
        elif t == "input":
            if attr_map.get("type", "").lower() == "password":
                self.has_password_input = True

    def handle_data(self, data: str) -> None:
        if self._in_script and not self._current_script_has_src:
            self._current_script_buf.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "script" and self._in_script:
            body = "".join(self._current_script_buf).strip()
            if not self._current_script_has_src and body:
                self.inline_script_count += 1
                for m in re.finditer(r"sourceMappingURL\s*=\s*([^\s*]+)", body):
                    self.source_map_refs.append(m.group(1))
            self._in_script = False
            self._current_script_has_src = False
            self._current_script_buf = []


def _extract_apex_domain(hostname: str) -> Optional[str]:
    host = hostname.strip().lower().rstrip(".")
    if not host or host == "localhost":
        return None
    try:
        ipaddress.ip_address(host)
        return None  # IP literal, not a DNS domain
    except ValueError:
        pass
    parts = host.split(".")
    if len(parts) < 2:
        return None
    if len(parts) >= 3 and ".".join(parts[-2:]) in MULTI_PART_TLDS:
        return ".".join(parts[-3:])
    return ".".join(parts[-2:])


def _parse_csp(csp_value: str) -> Dict[str, List[str]]:
    directives: Dict[str, List[str]] = {}
    for raw_part in csp_value.split(";"):
        part = raw_part.strip()
        if not part:
            continue
        tokens = part.split()
        name = tokens[0].lower()
        # Per CSP spec, duplicate directives are ignored after the first occurrence
        if name not in directives:
            directives[name] = tokens[1:]
    return directives


class PassiveWebScanner:
    """Performs strictly passive posture checks on a live URL."""

    def __init__(
        self,
        url: str,
        extra_urls: Optional[List[str]] = None,
        skip_tls: bool = False,
        skip_dns: bool = False,
        timeout: int = DEFAULT_TIMEOUT,
    ) -> None:
        self.url = url.strip()
        self.extra_urls = extra_urls or []
        self.skip_tls = skip_tls
        self.skip_dns = skip_dns
        self.timeout = timeout
        self.findings: List[Finding] = []
        self.posture_checks: List[PostureCheck] = []
        self.warnings: List[str] = []
        self.requests_made: int = 0
        self._no_redirect_opener = urllib.request.build_opener(_NoRedirectHandler())

    def scan(self) -> None:
        parsed = urllib.parse.urlparse(self.url)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            self.warnings.append(f"Invalid target URL (must be http:// or https://): {self.url}")
            return

        host = parsed.hostname
        port = parsed.port or (443 if parsed.scheme == "https" else 80)

        # 1. TLS & HTTP->HTTPS redirect checks
        if parsed.scheme == "https":
            if not self.skip_tls:
                self._check_tls(host, port)
                if port == 443:
                    self._check_http_to_https_redirect(host)
        else:
            self.posture_checks.append(
                PostureCheck("tls", "HTTPS transport", "FAIL", f"Target URL uses cleartext HTTP ({self.url})", "Serve all web traffic exclusively over HTTPS with HSTS.")
            )
            self.findings.append(
                Finding(
                    rule_id="TLS-CLEARTEXT-HTTP",
                    title="Target website is accessed over unencrypted HTTP",
                    severity="HIGH",
                    confidence="HIGH",
                    domain="transport_dns",
                    source="passive_http",
                    owasp_2025="A04:2025",
                    asvs_5="V12.1",
                    cwe="CWE-319",
                    location=self.url,
                    evidence=f"Scheme is http:// on {host}:{port}",
                    attack_vector="Traffic over cleartext HTTP can be eavesdropped or altered by any network intermediary (MitM), exposing credentials and cookies.",
                    remediation="Enable TLS 1.2+/1.3 with a trusted certificate, redirect all HTTP traffic (301/308) to HTTPS, and enable HSTS.",
                    hardening_phase="P0",
                )
            )

        # 2. Primary passive GET request
        status, headers, body, final_url = self._passive_get(self.url, follow_redirects=True)
        if status is None:
            return

        self._audit_headers(final_url, headers, parsed.scheme == "https")
        self._audit_cookies(final_url, headers, parsed.scheme == "https")
        if body is not None:
            content_type = (headers.get("Content-Type") or "").lower()
            if "html" in content_type or body.lstrip().startswith("<"):
                self._audit_html(final_url, body, headers)

        # 3. Passive CORS posture check (read-only GET with benign Origin headers)
        self._audit_cors_passive(final_url)

        # 4. Well-known metadata (security.txt, robots.txt)
        origin = f"{parsed.scheme}://{parsed.netloc}"
        self._check_security_txt(origin)
        self._check_robots_txt(origin)

        # 5. Optional user-supplied extra URLs (strictly same host, capped)
        for raw_extra in self.extra_urls[:5]:
            ep = urllib.parse.urlparse(raw_extra)
            if ep.scheme not in {"http", "https"} or ep.hostname != host:
                self.warnings.append(f"Skipped extra URL outside target host `{host}`: {raw_extra}")
                continue
            es, eh, _, efinal = self._passive_get(raw_extra, follow_redirects=True)
            if es is not None:
                self._audit_headers(efinal, eh, ep.scheme == "https", is_secondary=True)
                self._audit_cookies(efinal, eh, ep.scheme == "https")

        # 6. Passive DNS & Domain Security Checks
        if not self.skip_dns:
            self._audit_dns(host)

    def _passive_get(
        self,
        url: str,
        extra_headers: Optional[Dict[str, str]] = None,
        follow_redirects: bool = True,
    ) -> Tuple[Optional[int], Message, Optional[str], str]:
        if self.requests_made >= MAX_PASSIVE_REQUESTS:
            self.warnings.append(f"Passive request cap ({MAX_PASSIVE_REQUESTS}) reached; skipped {url}")
            return None, Message(), None, url

        self.requests_made += 1
        req_headers = {"User-Agent": USER_AGENT, "Accept": "text/html,application/json,*/*;q=0.8"}
        if extra_headers:
            req_headers.update(extra_headers)
        req = urllib.request.Request(url, headers=req_headers, method="GET")

        try:
            if follow_redirects:
                resp = urllib.request.urlopen(req, timeout=self.timeout)
            else:
                resp = self._no_redirect_opener.open(req, timeout=self.timeout)
            with resp:
                raw = resp.read(MAX_HTML_BYTES)
                body = raw.decode("utf-8", errors="replace")
                return resp.status, resp.headers, body, resp.geturl()
        except urllib.error.HTTPError as e:
            try:
                raw = e.read(MAX_HTML_BYTES)
                body = raw.decode("utf-8", errors="replace")
            except Exception:
                body = None
            finally:
                try:
                    e.close()
                except Exception:
                    pass
            return e.code, e.headers, body, url
        except (urllib.error.URLError, socket.timeout, TimeoutError, OSError, ssl.SSLError) as exc:
            self.warnings.append(f"Passive GET failed for {url}: {exc}")
            return None, Message(), None, url

    def _check_http_to_https_redirect(self, host: str) -> None:
        http_url = f"http://{host}/"
        status, headers, _, _ = self._passive_get(http_url, follow_redirects=False)
        if status is None:
            self.posture_checks.append(
                PostureCheck("tls", "HTTP -> HTTPS Redirect", "INFO", "Port 80 unreachable or timed out (HTTPS-only or firewalled)")
            )
            return
        loc = headers.get("Location") or ""
        if status in {301, 302, 307, 308} and loc.lower().startswith("https://"):
            loc_host = (urllib.parse.urlparse(loc).hostname or "").lower()
            if status in {301, 308} and loc_host == host.lower():
                self.posture_checks.append(
                    PostureCheck("tls", "HTTP -> HTTPS Redirect", "PASS", f"HTTP {status} redirects directly to {loc}")
                )
            else:
                self.posture_checks.append(
                    PostureCheck("tls", "HTTP -> HTTPS Redirect", "WARN", f"HTTP {status} redirects to {loc} (prefer 301/308 to same host first for HSTS preload)")
                )
        else:
            self.posture_checks.append(
                PostureCheck("tls", "HTTP -> HTTPS Redirect", "FAIL", f"HTTP port 80 returned status {status} without HTTPS redirect")
            )
            self.findings.append(
                Finding(
                    rule_id="TLS-NO-HTTPS-REDIRECT",
                    title="Cleartext HTTP does not cleanly redirect to HTTPS",
                    severity="HIGH",
                    confidence="HIGH",
                    domain="transport_dns",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V12.1",
                    cwe="CWE-319",
                    location=http_url,
                    evidence=f"GET {http_url} -> HTTP {status}, Location: {loc or '(none)'}",
                    attack_vector="Users typing your bare domain without https:// may connect in cleartext or be downgraded via SSL-stripping attacks.",
                    remediation="Configure a permanent 301/308 redirect from http:// to https:// on the same host before any www/apex redirect.",
                    hardening_phase="P0",
                )
            )

    def _check_tls(self, host: str, port: int) -> None:
        ctx = ssl.create_default_context()
        try:
            with socket.create_connection((host, port), timeout=self.timeout) as sock:
                with ctx.wrap_socket(sock, server_hostname=host) as ssock:
                    proto = ssock.version() or "unknown"
                    cipher = ssock.cipher()
                    cert = ssock.getpeercert()
        except ssl.SSLCertVerificationError as exc:
            self.posture_checks.append(
                PostureCheck("tls", "TLS Certificate Validation", "FAIL", f"Certificate verification failed: {exc}")
            )
            self.findings.append(
                Finding(
                    rule_id="TLS-CERT-INVALID",
                    title="TLS certificate fails standard trust/hostname verification",
                    severity="CRITICAL",
                    confidence="HIGH",
                    domain="transport_dns",
                    source="passive_tls",
                    owasp_2025="A04:2025",
                    asvs_5="V12.1",
                    cwe="CWE-295",
                    location=f"https://{host}:{port}",
                    evidence=str(exc),
                    attack_vector="Invalid, expired, self-signed, or hostname-mismatched certificates break browser trust and expose users to MitM interception.",
                    remediation="Install a valid certificate issued by a trusted CA covering all active hostnames and configure automatic renewal.",
                    hardening_phase="P0",
                )
            )
            return
        except (OSError, socket.timeout, ssl.SSLError) as exc:
            self.warnings.append(f"TLS handshake inspection failed for {host}:{port}: {exc}")
            return

        # Protocol version check
        if proto == "TLSv1.3":
            self.posture_checks.append(
                PostureCheck("tls", "TLS Protocol Version", "PASS", f"Negotiated {proto} ({cipher[0] if cipher else 'unknown'})")
            )
        elif proto == "TLSv1.2":
            self.posture_checks.append(
                PostureCheck("tls", "TLS Protocol Version", "PASS", f"Negotiated {proto} ({cipher[0] if cipher else 'unknown'}); consider enabling TLS 1.3")
            )
        else:
            self.posture_checks.append(
                PostureCheck("tls", "TLS Protocol Version", "FAIL", f"Negotiated legacy protocol {proto}")
            )
            self.findings.append(
                Finding(
                    rule_id="TLS-LEGACY-PROTOCOL",
                    title=f"Deprecated TLS protocol negotiated: {proto}",
                    severity="HIGH",
                    confidence="HIGH",
                    domain="transport_dns",
                    source="passive_tls",
                    owasp_2025="A04:2025",
                    asvs_5="V12.1",
                    cwe="CWE-327",
                    location=f"https://{host}:{port}",
                    evidence=f"Protocol: {proto}, Cipher: {cipher}",
                    attack_vector="Legacy TLS 1.0/1.1 protocols have known cryptographic weaknesses and are rejected by modern security standards.",
                    remediation="Disable TLS 1.0/1.1 and enable TLS 1.2 + TLS 1.3 with AEAD cipher suites (ECDHE + AES-GCM / ChaCha20-Poly1305).",
                    hardening_phase="P0",
                )
            )

        # Certificate expiration check
        not_after = cert.get("notAfter") if cert else None
        if not_after:
            try:
                exp = datetime.datetime.strptime(not_after, "%b %d %H:%M:%S %Y %Z").replace(tzinfo=datetime.timezone.utc)
                days_left = (exp - datetime.datetime.now(datetime.timezone.utc)).days
                if days_left < 0:
                    self.posture_checks.append(PostureCheck("tls", "TLS Certificate Expiry", "FAIL", f"Certificate expired {-days_left} days ago ({not_after})"))
                    self.findings.append(
                        Finding(
                            rule_id="TLS-CERT-EXPIRED",
                            title="TLS certificate is expired",
                            severity="CRITICAL",
                            confidence="HIGH",
                            domain="transport_dns",
                            source="passive_tls",
                            owasp_2025="A04:2025",
                            asvs_5="V12.1",
                            cwe="CWE-298",
                            location=f"https://{host}:{port}",
                            evidence=f"notAfter: {not_after}",
                            attack_vector="Expired certificates cause hard browser warnings, outage, and condition users to click through MitM warnings.",
                            remediation="Renew the TLS certificate immediately and configure automated renewal + expiry alerting at 30/14/7 days.",
                            hardening_phase="P0",
                        )
                    )
                elif days_left <= 14:
                    self.posture_checks.append(PostureCheck("tls", "TLS Certificate Expiry", "WARN", f"Certificate expires in {days_left} days ({not_after})"))
                    self.findings.append(
                        Finding(
                            rule_id="TLS-CERT-EXPIRING-SOON",
                            title=f"TLS certificate expires in {days_left} days",
                            severity="HIGH",
                            confidence="HIGH",
                            domain="transport_dns",
                            source="passive_tls",
                            owasp_2025="A02:2025",
                            asvs_5="V12.1",
                            cwe="CWE-298",
                            location=f"https://{host}:{port}",
                            evidence=f"notAfter: {not_after} ({days_left} days remaining)",
                            attack_vector="Imminent certificate expiry risks service outage or failed automated renewal going unnoticed.",
                            remediation="Verify ACME/managed certificate auto-renewal immediately and add expiry alerts.",
                            hardening_phase="P0",
                        )
                    )
                elif days_left <= 30:
                    self.posture_checks.append(PostureCheck("tls", "TLS Certificate Expiry", "WARN", f"Certificate expires in {days_left} days ({not_after})"))
                else:
                    self.posture_checks.append(PostureCheck("tls", "TLS Certificate Expiry", "PASS", f"Valid for {days_left} more days (until {not_after})"))
            except ValueError:
                pass

    def _audit_headers(self, url: str, headers: Message, is_https: bool, is_secondary: bool = False) -> None:
        h_low = {k.lower(): v for k, v in headers.items()}

        # 1. Content-Security-Policy (CSP)
        csp = h_low.get("content-security-policy")
        csp_ro = h_low.get("content-security-policy-report-only")
        csp_directives: Dict[str, List[str]] = {}

        if csp:
            csp_directives = _parse_csp(csp)
            self._evaluate_csp(url, csp, csp_directives, is_secondary)
        elif csp_ro:
            csp_directives = _parse_csp(csp_ro)
            if not is_secondary:
                self.posture_checks.append(
                    PostureCheck("headers", "Content-Security-Policy", "WARN", "Only Report-Only CSP is present; not yet enforced")
                )
            self.findings.append(
                Finding(
                    rule_id="HDR-CSP-REPORT-ONLY",
                    title="Content-Security-Policy is only in Report-Only mode (not enforced)",
                    severity="MEDIUM",
                    confidence="HIGH",
                    domain="misconfiguration",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V3.4",
                    cwe="CWE-693",
                    location=url,
                    evidence=f"Content-Security-Policy-Report-Only: {csp_ro[:110]}",
                    attack_vector="Report-Only CSP monitors violations without blocking injected scripts or unauthorized data exfiltration.",
                    remediation="Review violation reports, tighten directives, and promote the policy to an enforced `Content-Security-Policy` header.",
                    hardening_phase="P1",
                )
            )
        else:
            if not is_secondary:
                self.posture_checks.append(
                    PostureCheck("headers", "Content-Security-Policy", "FAIL", "Missing Content-Security-Policy header")
                )
            self.findings.append(
                Finding(
                    rule_id="HDR-MISSING-CSP",
                    title="Missing Content-Security-Policy (CSP) header",
                    severity="HIGH",
                    confidence="HIGH",
                    domain="misconfiguration",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V3.4",
                    cwe="CWE-693",
                    location=url,
                    evidence="Content-Security-Policy header absent",
                    attack_vector="Without CSP, any XSS bug or injected third-party script can execute arbitrary JavaScript and exfiltrate tokens/PII to attacker servers.",
                    remediation="Deploy a strict nonce/hash-based CSP (start with Report-Only, then enforce): `default-src 'self'; script-src 'self' 'nonce-{RANDOM}'; object-src 'none'; base-uri 'self'; frame-ancestors 'none';`.",
                    hardening_phase="P1",
                )
            )

        # 2. Strict-Transport-Security (HSTS)
        hsts = h_low.get("strict-transport-security")
        if is_https:
            if not hsts:
                if not is_secondary:
                    self.posture_checks.append(PostureCheck("headers", "Strict-Transport-Security (HSTS)", "FAIL", "Missing HSTS header on HTTPS response"))
                self.findings.append(
                    Finding(
                        rule_id="HDR-MISSING-HSTS",
                        title="Missing Strict-Transport-Security (HSTS) header",
                        severity="MEDIUM",
                        confidence="HIGH",
                        domain="transport_dns",
                        source="passive_http",
                        owasp_2025="A02:2025",
                        asvs_5="V12.1",
                        cwe="CWE-523",
                        location=url,
                        evidence="Strict-Transport-Security header absent",
                        attack_vector="Without HSTS, first-request HTTP connections can be intercepted via SSL-stripping before redirecting to HTTPS.",
                        remediation="Add `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload` once all subdomains support HTTPS.",
                        hardening_phase="P1",
                    )
                )
            else:
                m_age = re.search(r"max-age\s*=\s*(\d+)", hsts, re.IGNORECASE)
                max_age = int(m_age.group(1)) if m_age else 0
                if max_age < 31536000:
                    if not is_secondary:
                        self.posture_checks.append(PostureCheck("headers", "Strict-Transport-Security (HSTS)", "WARN", f"HSTS max-age={max_age} (< 1 year)"))
                    self.findings.append(
                        Finding(
                            rule_id="HDR-WEAK-HSTS",
                            title=f"HSTS max-age is too short ({max_age}s < 31536000s)",
                            severity="LOW",
                            confidence="HIGH",
                            domain="transport_dns",
                            source="passive_http",
                            owasp_2025="A02:2025",
                            asvs_5="V12.1",
                            cwe="CWE-523",
                            location=url,
                            evidence=f"Strict-Transport-Security: {hsts}",
                            attack_vector="Short HSTS durations allow returning users' browsers to revert to cleartext HTTP after cache expiration.",
                            remediation="Increase max-age to at least `31536000` (ideally `63072000; includeSubDomains; preload`).",
                            hardening_phase="P1",
                        )
                    )
                else:
                    if not is_secondary:
                        self.posture_checks.append(PostureCheck("headers", "Strict-Transport-Security (HSTS)", "PASS", hsts))

        # 3. X-Content-Type-Options
        xcto = (h_low.get("x-content-type-options") or "").strip().lower()
        if xcto != "nosniff":
            if not is_secondary:
                self.posture_checks.append(PostureCheck("headers", "X-Content-Type-Options", "FAIL", f"Got `{xcto or '(missing)'}` instead of `nosniff`"))
            self.findings.append(
                Finding(
                    rule_id="HDR-MISSING-XCTO",
                    title="Missing `X-Content-Type-Options: nosniff` header",
                    severity="MEDIUM",
                    confidence="HIGH",
                    domain="misconfiguration",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V3.4",
                    cwe="CWE-16",
                    location=url,
                    evidence=f"X-Content-Type-Options: {xcto or '(missing)'}",
                    attack_vector="Browsers may MIME-sniff non-script responses (like user uploads or text) as executable HTML/JS, enabling XSS.",
                    remediation="Set `X-Content-Type-Options: nosniff` globally on all responses.",
                    hardening_phase="P1",
                )
            )
        elif not is_secondary:
            self.posture_checks.append(PostureCheck("headers", "X-Content-Type-Options", "PASS", "nosniff"))

        # 4. Clickjacking protection (CSP frame-ancestors OR X-Frame-Options)
        xfo = (h_low.get("x-frame-options") or "").strip().upper()
        has_frame_ancestors = "frame-ancestors" in csp_directives
        if not has_frame_ancestors and xfo not in {"DENY", "SAMEORIGIN"}:
            if not is_secondary:
                self.posture_checks.append(PostureCheck("headers", "Clickjacking Protection (XFO / frame-ancestors)", "FAIL", "Neither CSP frame-ancestors nor X-Frame-Options is set"))
            self.findings.append(
                Finding(
                    rule_id="HDR-MISSING-CLICKJACKING",
                    title="Missing clickjacking defense (CSP `frame-ancestors` and `X-Frame-Options`)",
                    severity="MEDIUM",
                    confidence="HIGH",
                    domain="misconfiguration",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V3.4",
                    cwe="CWE-1021",
                    location=url,
                    evidence=f"X-Frame-Options: {xfo or '(missing)'}; CSP frame-ancestors: absent",
                    attack_vector="An attacker can embed your site in a transparent iframe and trick authenticated users into clicking sensitive buttons (UI redressing).",
                    remediation="Add `frame-ancestors 'none'` (or `'self'`) to your CSP header AND `X-Frame-Options: DENY` for legacy browser compatibility.",
                    hardening_phase="P1",
                )
            )
        elif not is_secondary:
            detail = f"frame-ancestors={' '.join(csp_directives.get('frame-ancestors', []))} | XFO={xfo or 'unset'}"
            self.posture_checks.append(PostureCheck("headers", "Clickjacking Protection (XFO / frame-ancestors)", "PASS", detail))

        # 5. Referrer-Policy
        rp = (h_low.get("referrer-policy") or "").strip().lower()
        safe_rp = {"no-referrer", "same-origin", "strict-origin", "strict-origin-when-cross-origin", "no-referrer, strict-origin-when-cross-origin"}
        if not rp or rp == "unsafe-url":
            if not is_secondary:
                self.posture_checks.append(PostureCheck("headers", "Referrer-Policy", "WARN", f"Value: `{rp or '(missing)'}`"))
            self.findings.append(
                Finding(
                    rule_id="HDR-WEAK-REFERRER-POLICY",
                    title="Missing or leaky `Referrer-Policy` header",
                    severity="LOW",
                    confidence="HIGH",
                    domain="misconfiguration",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V3.4",
                    cwe="CWE-200",
                    location=url,
                    evidence=f"Referrer-Policy: {rp or '(missing)'}",
                    attack_vector="Full URLs (potentially containing password-reset tokens, internal IDs, or PII query params) may leak to third-party sites in the Referer header.",
                    remediation="Set `Referrer-Policy: strict-origin-when-cross-origin` (or `no-referrer` for sensitive portals).",
                    hardening_phase="P1",
                )
            )
        elif not is_secondary:
            status_rp = "PASS" if rp in safe_rp else "WARN"
            self.posture_checks.append(PostureCheck("headers", "Referrer-Policy", status_rp, rp))

        # 6. Permissions-Policy
        pp = h_low.get("permissions-policy")
        if not pp:
            if not is_secondary:
                self.posture_checks.append(PostureCheck("headers", "Permissions-Policy", "WARN", "Missing Permissions-Policy header"))
            self.findings.append(
                Finding(
                    rule_id="HDR-MISSING-PERMISSIONS-POLICY",
                    title="Missing `Permissions-Policy` header",
                    severity="LOW",
                    confidence="HIGH",
                    domain="misconfiguration",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V3.4",
                    cwe="CWE-693",
                    location=url,
                    evidence="Permissions-Policy header absent",
                    attack_vector="Embedded third-party scripts or iframes are not explicitly restricted from requesting camera, microphone, geolocation, or payment APIs.",
                    remediation="Set `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()` (enabling only features your site truly needs).",
                    hardening_phase="P2",
                )
            )
        elif not is_secondary:
            self.posture_checks.append(PostureCheck("headers", "Permissions-Policy", "PASS", pp[:100]))

        # 7. Cross-Origin Isolation headers (COOP / CORP)
        coop = (h_low.get("cross-origin-opener-policy") or "").strip().lower()
        corp = (h_low.get("cross-origin-resource-policy") or "").strip().lower()
        if not coop:
            if not is_secondary:
                self.posture_checks.append(PostureCheck("headers", "Cross-Origin-Opener-Policy (COOP)", "WARN", "Missing COOP header"))
            self.findings.append(
                Finding(
                    rule_id="HDR-MISSING-COOP",
                    title="Missing `Cross-Origin-Opener-Policy` (COOP) header",
                    severity="LOW",
                    confidence="HIGH",
                    domain="misconfiguration",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V3.5",
                    cwe="CWE-346",
                    location=url,
                    evidence="Cross-Origin-Opener-Policy header absent",
                    attack_vector="Cross-origin popup windows can retain references and share a browsing context group, increasing XS-Leak and side-channel exposure.",
                    remediation="Add `Cross-Origin-Opener-Policy: same-origin` (or `same-origin-allow-popups` if OAuth/payment popups are used).",
                    hardening_phase="P2",
                )
            )
        elif not is_secondary:
            self.posture_checks.append(PostureCheck("headers", "Cross-Origin-Opener-Policy (COOP)", "PASS", coop))

        if not is_secondary:
            self.posture_checks.append(
                PostureCheck("headers", "Cross-Origin-Resource-Policy (CORP)", "PASS" if corp else "INFO", corp or "Not set (recommended: same-origin or same-site)")
            )

        # 8. Deprecated X-XSS-Protection check
        xxp = (h_low.get("x-xss-protection") or "").strip()
        if xxp and not xxp.startswith("0"):
            self.findings.append(
                Finding(
                    rule_id="HDR-DEPRECATED-XXSS",
                    title=f"Deprecated `X-XSS-Protection: {xxp}` header enabled",
                    severity="INFO",
                    confidence="HIGH",
                    domain="misconfiguration",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V3.4",
                    cwe="CWE-693",
                    location=url,
                    evidence=f"X-XSS-Protection: {xxp}",
                    attack_vector="OWASP recommends disabling or removing X-XSS-Protection because legacy browser XSS filters can introduce XS-Leak and selective-script-blocking bugs.",
                    remediation="Remove `X-XSS-Protection` (or set `X-XSS-Protection: 0`) and rely on a strong `Content-Security-Policy` instead.",
                    hardening_phase="P2",
                )
            )

        # 9. Server / Technology Version Disclosure
        disclosed: List[str] = []
        for hname in ("x-powered-by", "x-aspnet-version", "x-aspnetmvc-version", "x-generator"):
            if hname in h_low:
                disclosed.append(f"{hname}: {h_low[hname]}")
        srv = h_low.get("server", "")
        if srv and re.search(r"/\d+\.\d+", srv):
            disclosed.append(f"server: {srv}")
        if disclosed:
            if not is_secondary:
                self.posture_checks.append(PostureCheck("headers", "Server/Tech Banner Hygiene", "WARN", "; ".join(disclosed)))
            self.findings.append(
                Finding(
                    rule_id="HDR-TECH-BANNER-LEAK",
                    title="HTTP response headers disclose backend server or framework versions",
                    severity="LOW",
                    confidence="HIGH",
                    domain="misconfiguration",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V13.4",
                    cwe="CWE-200",
                    location=url,
                    evidence="; ".join(disclosed),
                    attack_vector="Exposing exact runtime/server versions aids automated CVE fingerprinting and targeted reconnaissance.",
                    remediation="Disable `X-Powered-By` (e.g., `app.disable('x-powered-by')` or `poweredByHeader: false` in Next.js) and configure `server_tokens off;` in Nginx.",
                    hardening_phase="P2",
                )
            )
        elif not is_secondary:
            self.posture_checks.append(PostureCheck("headers", "Server/Tech Banner Hygiene", "PASS", f"No version banners leaked (Server: {srv or 'omitted'})"))

    def _evaluate_csp(self, url: str, raw_csp: str, dirs: Dict[str, List[str]], is_secondary: bool) -> None:
        script_src = dirs.get("script-src", dirs.get("default-src", []))
        issues: List[str] = []
        has_strict_dynamic = "'strict-dynamic'" in script_src
        has_nonce_or_hash = any(t.startswith(("'nonce-", "'sha256-", "'sha384-", "'sha512-")) for t in script_src)

        if "'unsafe-inline'" in script_src and not (has_strict_dynamic and has_nonce_or_hash):
            issues.append("script-src allows 'unsafe-inline' without nonce/hash + 'strict-dynamic'")
            self.findings.append(
                Finding(
                    rule_id="HDR-CSP-UNSAFE-INLINE",
                    title="Content-Security-Policy allows `'unsafe-inline'` scripts",
                    severity="HIGH",
                    confidence="HIGH",
                    domain="injection_xss",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V3.4",
                    cwe="CWE-693",
                    location=url,
                    evidence=f"script-src/default-src: {' '.join(script_src)[:110]}",
                    attack_vector="Allowing `'unsafe-inline'` neutralizes CSP's core XSS defense because injected inline `<script>` tags and event handlers still execute.",
                    remediation="Replace `'unsafe-inline'` in `script-src` with per-request cryptographic nonces (`'nonce-<random>'`) or hashes and `'strict-dynamic'`.",
                    hardening_phase="P1",
                )
            )

        if "'unsafe-eval'" in script_src:
            issues.append("script-src allows 'unsafe-eval'")
            self.findings.append(
                Finding(
                    rule_id="HDR-CSP-UNSAFE-EVAL",
                    title="Content-Security-Policy allows `'unsafe-eval'`",
                    severity="MEDIUM",
                    confidence="HIGH",
                    domain="injection_xss",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V3.4",
                    cwe="CWE-693",
                    location=url,
                    evidence=f"script-src/default-src: {' '.join(script_src)[:110]}",
                    attack_vector="Allowing `'unsafe-eval'` permits string-to-code execution via eval()/Function(), widening DOM-XSS impact.",
                    remediation="Remove `'unsafe-eval'` from CSP and replace any libraries relying on dynamic code evaluation.",
                    hardening_phase="P1",
                )
            )

        if any(tok in {"*", "http:", "https:", "data:"} for tok in script_src) and not has_strict_dynamic:
            issues.append("script-src permits overly broad wildcard/scheme sources")
            self.findings.append(
                Finding(
                    rule_id="HDR-CSP-BROAD-SCRIPT-SRC",
                    title="Content-Security-Policy permits wildcard or broad scheme in `script-src`",
                    severity="HIGH",
                    confidence="HIGH",
                    domain="injection_xss",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V3.4",
                    cwe="CWE-693",
                    location=url,
                    evidence=f"script-src/default-src: {' '.join(script_src)[:110]}",
                    attack_vector="Wildcard (`*`), `https:`, or `data:` in `script-src` lets attackers load arbitrary scripts from attacker-controlled hosts or data URIs.",
                    remediation="Restrict `script-src` to `'self'` and exact trusted origins (or nonces + `'strict-dynamic'`).",
                    hardening_phase="P1",
                )
            )

        if "object-src" not in dirs and "'none'" not in dirs.get("default-src", []):
            issues.append("missing object-src 'none'")
            self.findings.append(
                Finding(
                    rule_id="HDR-CSP-MISSING-OBJECT-SRC",
                    title="CSP is missing `object-src 'none'`",
                    severity="LOW",
                    confidence="HIGH",
                    domain="misconfiguration",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V3.4",
                    cwe="CWE-693",
                    location=url,
                    evidence=raw_csp[:110],
                    attack_vector="Without `object-src 'none'`, legacy plugin/embed elements can sometimes be abused to bypass script restrictions.",
                    remediation="Add `object-src 'none'; base-uri 'self';` to your Content-Security-Policy.",
                    hardening_phase="P2",
                )
            )

        if "base-uri" not in dirs:
            issues.append("missing base-uri")

        if not is_secondary:
            if issues:
                self.posture_checks.append(PostureCheck("headers", "Content-Security-Policy", "WARN", f"CSP present with weaknesses: {'; '.join(issues)}"))
            else:
                bonus = " (+ Trusted Types)" if "require-trusted-types-for" in dirs else ""
                self.posture_checks.append(PostureCheck("headers", "Content-Security-Policy", "PASS", f"Strong enforced CSP{bonus}"))

    def _audit_cookies(self, url: str, headers: Message, is_https: bool) -> None:
        raw_cookies = headers.get_all("Set-Cookie") or []
        if not raw_cookies:
            self.posture_checks.append(PostureCheck("cookies", "Response Cookie Security", "INFO", "No Set-Cookie headers emitted on this response"))
            return

        any_issue = False
        for raw in raw_cookies:
            parts = [p.strip() for p in raw.split(";") if p.strip()]
            if not parts or "=" not in parts[0]:
                continue
            cname = parts[0].split("=", 1)[0].strip()
            attrs_low = {p.split("=", 1)[0].strip().lower(): (p.split("=", 1)[1].strip() if "=" in p else True) for p in parts[1:]}
            is_sensitive = any(h in cname.lower() for h in SENSITIVE_COOKIE_HINTS)

            if is_https and "secure" not in attrs_low:
                any_issue = True
                self.findings.append(
                    Finding(
                        rule_id="COOKIE-MISSING-SECURE",
                        title=f"Cookie `{cname}` is missing the `Secure` attribute",
                        severity="HIGH" if is_sensitive else "MEDIUM",
                        confidence="HIGH",
                        domain="auth_sessions",
                        source="passive_http",
                        owasp_2025="A07:2025",
                        asvs_5="V3.3",
                        cwe="CWE-614",
                        location=url,
                        evidence=f"Set-Cookie: {cname}=***; {'; '.join(parts[1:])}",
                        attack_vector="Without `Secure`, the browser will transmit the cookie over any cleartext HTTP request to the domain, enabling interception.",
                        remediation=f"Add `Secure` to cookie `{cname}` (and consider the `__Host-` prefix for session cookies).",
                        hardening_phase="P0" if is_sensitive else "P1",
                    )
                )

            if is_sensitive and "httponly" not in attrs_low:
                any_issue = True
                self.findings.append(
                    Finding(
                        rule_id="COOKIE-MISSING-HTTPONLY",
                        title=f"Sensitive cookie `{cname}` is missing the `HttpOnly` attribute",
                        severity="HIGH",
                        confidence="HIGH",
                        domain="auth_sessions",
                        source="passive_http",
                        owasp_2025="A07:2025",
                        asvs_5="V3.3",
                        cwe="CWE-1004",
                        location=url,
                        evidence=f"Set-Cookie: {cname}=***; {'; '.join(parts[1:])}",
                        attack_vector="Any XSS flaw or third-party script can read `document.cookie` and immediately exfiltrate the user's session cookie.",
                        remediation=f"Set `HttpOnly` on `{cname}` so client-side JavaScript cannot access it.",
                        hardening_phase="P0",
                    )
                )

            samesite = str(attrs_low.get("samesite", "")).lower() if "samesite" in attrs_low else ""
            if not samesite:
                any_issue = True
                self.findings.append(
                    Finding(
                        rule_id="COOKIE-MISSING-SAMESITE",
                        title=f"Cookie `{cname}` does not explicitly declare `SameSite`",
                        severity="MEDIUM" if is_sensitive else "LOW",
                        confidence="HIGH",
                        domain="auth_sessions",
                        source="passive_http",
                        owasp_2025="A07:2025",
                        asvs_5="V3.3",
                        cwe="CWE-1275",
                        location=url,
                        evidence=f"Set-Cookie: {cname}=***; {'; '.join(parts[1:])}",
                        attack_vector="Omitting `SameSite` leaves CSRF cookie behavior dependent on browser defaults.",
                        remediation=f"Explicitly set `SameSite=Lax` (or `SameSite=Strict` for sensitive admin/session cookies) on `{cname}`.",
                        hardening_phase="P1",
                    )
                )
            elif samesite == "none" and "secure" not in attrs_low:
                any_issue = True
                self.findings.append(
                    Finding(
                        rule_id="COOKIE-SAMESITE-NONE-INSECURE",
                        title=f"Cookie `{cname}` sets `SameSite=None` without `Secure`",
                        severity="MEDIUM",
                        confidence="HIGH",
                        domain="auth_sessions",
                        source="passive_http",
                        owasp_2025="A07:2025",
                        asvs_5="V3.3",
                        cwe="CWE-614",
                        location=url,
                        evidence=f"Set-Cookie: {cname}=***; {'; '.join(parts[1:])}",
                        attack_vector="`SameSite=None` permits cross-site transmission and requires `Secure`; without it, modern browsers reject or downgrade protection.",
                        remediation=f"Change `{cname}` to `SameSite=Lax`/`Strict` unless cross-site embedding is required, and always pair with `Secure`.",
                        hardening_phase="P1",
                    )
                )

        if not any_issue:
            self.posture_checks.append(
                PostureCheck("cookies", "Response Cookie Security", "PASS", f"Audited {len(raw_cookies)} cookie(s); Secure/HttpOnly/SameSite flags look clean")
            )
        else:
            self.posture_checks.append(
                PostureCheck("cookies", "Response Cookie Security", "WARN", f"Found insecure cookie flag(s) across {len(raw_cookies)} cookie(s)")
            )

    def _audit_cors_passive(self, url: str) -> None:
        """Send strictly read-only GET with benign untrusted Origin headers to check
        whether the server dangerously reflects arbitrary or null origins."""
        test_origin = "https://example.invalid"
        status, headers, _, _ = self._passive_get(url, extra_headers={"Origin": test_origin}, follow_redirects=False)
        if status is None:
            return
        acao = (headers.get("Access-Control-Allow-Origin") or "").strip()
        acac = (headers.get("Access-Control-Allow-Credentials") or "").strip().lower()

        cors_bad = False
        if acao == test_origin:
            cors_bad = True
            sev = "CRITICAL" if acac == "true" else "HIGH"
            self.findings.append(
                Finding(
                    rule_id="CORS-ARBITRARY-ORIGIN-REFLECTION",
                    title="Server reflects untrusted `Origin` in `Access-Control-Allow-Origin`",
                    severity=sev,
                    confidence="HIGH",
                    domain="access_control",
                    source="passive_http",
                    owasp_2025="A01:2025",
                    asvs_5="V3.4",
                    cwe="CWE-942",
                    location=url,
                    evidence=f"Sent Origin: {test_origin} -> ACAO: {acao}, ACAC: {acac or '(unset)'}",
                    attack_vector=(
                        "Arbitrary origin reflection"
                        + (" combined with Allow-Credentials: true " if acac == "true" else " ")
                        + "allows any malicious website to read cross-origin responses from your site in a victim's browser."
                    ),
                    remediation="Validate incoming `Origin` against a strict allowlist of exact trusted origins and emit `Vary: Origin`.",
                    hardening_phase="P0",
                )
            )
        elif acao == "*" and acac == "true":
            cors_bad = True
            self.findings.append(
                Finding(
                    rule_id="CORS-WILDCARD-WITH-CREDS",
                    title="CORS combines `Access-Control-Allow-Origin: *` with `Allow-Credentials: true`",
                    severity="HIGH",
                    confidence="HIGH",
                    domain="access_control",
                    source="passive_http",
                    owasp_2025="A01:2025",
                    asvs_5="V3.4",
                    cwe="CWE-942",
                    location=url,
                    evidence=f"ACAO: {acao}, ACAC: {acac}",
                    attack_vector="Wildcard CORS paired with credentials signals broken origin enforcement on authenticated endpoints.",
                    remediation="Use an explicit trusted origin allowlist whenever credentials are enabled.",
                    hardening_phase="P0",
                )
            )

        # Also test Origin: null (sandboxed iframe bypass)
        s2, h2, _, _ = self._passive_get(url, extra_headers={"Origin": "null"}, follow_redirects=False)
        if s2 is not None and (h2.get("Access-Control-Allow-Origin") or "").strip().lower() == "null":
            cors_bad = True
            acac2 = (h2.get("Access-Control-Allow-Credentials") or "").strip().lower()
            self.findings.append(
                Finding(
                    rule_id="CORS-NULL-ORIGIN-ALLOWED",
                    title="CORS allows `Origin: null`",
                    severity="HIGH" if acac2 == "true" else "MEDIUM",
                    confidence="HIGH",
                    domain="access_control",
                    source="passive_http",
                    owasp_2025="A01:2025",
                    asvs_5="V3.4",
                    cwe="CWE-942",
                    location=url,
                    evidence=f"Sent Origin: null -> ACAO: null, ACAC: {acac2 or '(unset)'}",
                    attack_vector="Any attacker webpage can generate `Origin: null` from a sandboxed iframe to bypass origin checks.",
                    remediation="Never whitelist the `null` origin in CORS configuration.",
                    hardening_phase="P0",
                )
            )

        if not cors_bad:
            self.posture_checks.append(
                PostureCheck("cors", "Passive CORS Origin Reflection", "PASS", f"Did not reflect untrusted or null origins (ACAO={acao or 'unset'})")
            )
        else:
            self.posture_checks.append(
                PostureCheck("cors", "Passive CORS Origin Reflection", "FAIL", "Permissive or reflected CORS origin detected")
            )

    def _audit_html(self, url: str, body: str, headers: Message) -> None:
        parsed = urllib.parse.urlparse(url)
        inspector = _PassiveHTMLInspector(parsed.scheme, parsed.hostname or "")
        try:
            inspector.feed(body)
        except Exception:
            return

        if inspector.mixed_content:
            sample = ", ".join(f"{t}:{u}" for t, u in inspector.mixed_content[:3])
            self.posture_checks.append(PostureCheck("html", "Mixed Content Check", "FAIL", f"{len(inspector.mixed_content)} HTTP asset(s) on HTTPS page"))
            self.findings.append(
                Finding(
                    rule_id="HTML-MIXED-CONTENT",
                    title=f"Mixed content: {len(inspector.mixed_content)} insecure `http://` resource(s) referenced on HTTPS page",
                    severity="HIGH" if any(t in {"script", "link", "iframe"} for t, _ in inspector.mixed_content) else "MEDIUM",
                    confidence="HIGH",
                    domain="transport_dns",
                    source="passive_http",
                    owasp_2025="A04:2025",
                    asvs_5="V12.1",
                    cwe="CWE-319",
                    location=url,
                    evidence=sample[:120],
                    attack_vector="Active mixed content (HTTP scripts/CSS) can be hijacked in transit to inject malicious JavaScript into an otherwise HTTPS site.",
                    remediation="Update all subresource URLs to `https://` and add `upgrade-insecure-requests` to your CSP.",
                    hardening_phase="P0",
                )
            )
        else:
            self.posture_checks.append(PostureCheck("html", "Mixed Content Check", "PASS", "No cleartext http:// subresources found on page"))

        if inspector.scripts_without_sri:
            self.posture_checks.append(
                PostureCheck("html", "Subresource Integrity (SRI)", "WARN", f"{len(inspector.scripts_without_sri)} external script(s) missing SRI")
            )
            self.findings.append(
                Finding(
                    rule_id="HTML-MISSING-SRI",
                    title=f"{len(inspector.scripts_without_sri)} third-party external script(s) lack Subresource Integrity (`integrity`)",
                    severity="MEDIUM",
                    confidence="HIGH",
                    domain="integrity",
                    source="passive_http",
                    owasp_2025="A08:2025",
                    asvs_5="V3.6",
                    cwe="CWE-353",
                    location=url,
                    evidence=", ".join(inspector.scripts_without_sri[:3])[:120],
                    attack_vector="If a third-party CDN is compromised, tampered JavaScript will execute directly in your visitors' browsers.",
                    remediation="Self-host versioned scripts via your bundle or add `integrity=\"sha384-...\" crossorigin=\"anonymous\"` attributes.",
                    hardening_phase="P1",
                )
            )
        else:
            self.posture_checks.append(PostureCheck("html", "Subresource Integrity (SRI)", "PASS", "No unverified third-party external <script> tags found"))

        if inspector.unsafe_blank_links:
            self.findings.append(
                Finding(
                    rule_id="HTML-UNSAFE-TARGET-BLANK",
                    title=f"{len(inspector.unsafe_blank_links)} external `target=\"_blank\"` link(s) missing `rel=\"noopener\"`",
                    severity="LOW",
                    confidence="HIGH",
                    domain="injection_xss",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V3.5",
                    cwe="CWE-1022",
                    location=url,
                    evidence=", ".join(inspector.unsafe_blank_links[:3])[:120],
                    attack_vector="Legacy browsers allow newly opened tabs to navigate the opener tab via `window.opener` (reverse tabnabbing).",
                    remediation="Add `rel=\"noopener noreferrer\"` to all external links using `target=\"_blank\"`.",
                    hardening_phase="P2",
                )
            )

        if inspector.insecure_forms or (parsed.scheme == "http" and inspector.has_password_input):
            self.findings.append(
                Finding(
                    rule_id="HTML-INSECURE-FORM",
                    title="Form submits over cleartext HTTP or renders password field on HTTP page",
                    severity="CRITICAL",
                    confidence="HIGH",
                    domain="transport_dns",
                    source="passive_http",
                    owasp_2025="A04:2025",
                    asvs_5="V12.1",
                    cwe="CWE-319",
                    location=url,
                    evidence=f"insecure_forms={inspector.insecure_forms[:2]}, http_password={parsed.scheme == 'http' and inspector.has_password_input}",
                    attack_vector="Credentials or sensitive form data submitted over cleartext HTTP can be captured trivially on the network.",
                    remediation="Serve all forms exclusively over HTTPS and use HTTPS-only relative/absolute form actions + CSP `form-action 'self'`.",
                    hardening_phase="P0",
                )
            )

        # Check rendered HTML for accidental leaked live secret keys (passive inspection)
        live_secret_pat = re.compile(r"\b(?:AKIA[0-9A-Z]{16}|(?:sk_live|rk_live)_[0-9a-zA-Z]{16,}|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----)\b")
        m_sec = live_secret_pat.search(body)
        if m_sec:
            self.findings.append(
                Finding(
                    rule_id="HTML-LIVE-SECRET-EXPOSED",
                    title="Potential live secret key exposed in public HTML response",
                    severity="CRITICAL",
                    confidence="HIGH",
                    domain="crypto_secrets",
                    source="passive_http",
                    owasp_2025="A04:2025",
                    asvs_5="V14.3",
                    cwe="CWE-200",
                    location=url,
                    evidence=redact_secret(m_sec.group(0)),
                    attack_vector="Any visitor or automated scraper loading your public homepage immediately harvests this live credential.",
                    remediation="Revoke and rotate the credential immediately, remove it from client-side code/templates, and keep secrets server-only.",
                    hardening_phase="P0",
                )
            )

        if inspector.inline_script_count > 0 or inspector.inline_event_handlers > 0:
            self.posture_checks.append(
                PostureCheck(
                    "html",
                    "CSP Strictness Readiness",
                    "INFO",
                    f"Observed {inspector.inline_script_count} inline <script> block(s) and {inspector.inline_event_handlers} inline on* event handler(s)",
                    "Use CSP nonces/hashes for inline scripts and move inline event handlers to external bundled JS.",
                )
            )

    def _check_security_txt(self, origin: str) -> None:
        sec_url = f"{origin}/.well-known/security.txt"
        status, headers, body, _ = self._passive_get(sec_url, follow_redirects=True)
        if status == 200 and body and "contact:" in body.lower():
            m_exp = re.search(r"^Expires:\s*(.+)$", body, re.IGNORECASE | re.MULTILINE)
            if m_exp:
                raw_exp = m_exp.group(1).strip()
                self.posture_checks.append(
                    PostureCheck("headers", "RFC 9116 security.txt", "PASS", f"Present at /.well-known/security.txt (Expires: {raw_exp})")
                )
            else:
                self.posture_checks.append(
                    PostureCheck("headers", "RFC 9116 security.txt", "WARN", "Present, but missing mandatory `Expires:` field per RFC 9116")
                )
        else:
            self.posture_checks.append(
                PostureCheck(
                    "headers",
                    "RFC 9116 security.txt",
                    "INFO",
                    "No /.well-known/security.txt found",
                    "Publish /.well-known/security.txt with Contact: and Expires: fields so researchers can responsibly report issues.",
                )
            )

    def _check_robots_txt(self, origin: str) -> None:
        rob_url = f"{origin}/robots.txt"
        status, _, body, _ = self._passive_get(rob_url, follow_redirects=True)
        if status != 200 or not body:
            return
        sensitive_disallows: List[str] = []
        sensitive_kw = ("/admin", "/internal", "/backup", "/debug", "/private", "/secret", "/.env", "/.git", "/staging", "/phpinfo", "/wp-admin", "/graphql")
        for line in body.splitlines():
            m = re.match(r"^\s*Disallow\s*:\s*(\S+)", line, re.IGNORECASE)
            if m:
                path = m.group(1).strip()
                if any(kw in path.lower() for kw in sensitive_kw):
                    sensitive_disallows.append(path)
        if sensitive_disallows:
            self.findings.append(
                Finding(
                    rule_id="INFO-ROBOTS-SENSITIVE-HINTS",
                    title="robots.txt lists sensitive internal/admin paths (public reconnaissance map)",
                    severity="INFO",
                    confidence="HIGH",
                    domain="misconfiguration",
                    source="passive_http",
                    owasp_2025="A02:2025",
                    asvs_5="V13.4",
                    cwe="CWE-200",
                    location=rob_url,
                    evidence=f"Disallowed sensitive paths: {', '.join(sensitive_disallows[:6])}",
                    attack_vector="robots.txt is publicly readable and never enforces access control; listing admin/internal paths advertises high-value endpoints.",
                    remediation="Ensure every sensitive route enforces strict server-side auth/RBAC, return `X-Robots-Tag: noindex` on protected routes, and avoid advertising internal paths in robots.txt.",
                    hardening_phase="P2",
                )
            )

    def _dig_query(self, name: str, rtype: str) -> List[str]:
        if not shutil.which("dig"):
            return []
        try:
            proc = subprocess.run(
                ["dig", "+short", "+time=3", "+tries=1", name, rtype],
                capture_output=True,
                text=True,
                timeout=6,
                check=False,
            )
            if proc.returncode != 0:
                return []
            return [line.strip() for line in proc.stdout.splitlines() if line.strip()]
        except (OSError, subprocess.SubprocessError):
            return []

    def _audit_dns(self, host: str) -> None:
        apex = _extract_apex_domain(host)
        if not apex:
            self.posture_checks.append(PostureCheck("dns", "DNS Security Posture", "SKIP", f"Skipped DNS checks for local/IP target `{host}`"))
            return
        if not shutil.which("dig"):
            self.warnings.append("`dig` not found on PATH; skipped DNS security checks.")
            return

        # 1. CAA record
        caa = self._dig_query(host, "CAA") or (self._dig_query(apex, "CAA") if apex != host else [])
        if caa:
            self.posture_checks.append(PostureCheck("dns", "DNS CAA Record", "PASS", "; ".join(caa[:3])))
        else:
            self.posture_checks.append(PostureCheck("dns", "DNS CAA Record", "WARN", f"No CAA record found for {host}/{apex}"))
            self.findings.append(
                Finding(
                    rule_id="DNS-MISSING-CAA",
                    title=f"No DNS CAA record restricting TLS certificate issuance for `{apex}`",
                    severity="LOW",
                    confidence="HIGH",
                    domain="transport_dns",
                    source="passive_dns",
                    owasp_2025="A02:2025",
                    asvs_5="V12.1",
                    cwe="CWE-295",
                    location=f"DNS CAA {apex}",
                    evidence="Empty CAA record set",
                    attack_vector="Without CAA records, any globally trusted Certificate Authority can be tricked into issuing certificates for your domain.",
                    remediation=f"Publish CAA records authorizing only your chosen CA(s), e.g., `{apex}. CAA 0 issue \"letsencrypt.org\"` and `0 iodef \"mailto:security@{apex}\"`.",
                    hardening_phase="P1",
                )
            )

        # 2. SPF record
        txt_records = self._dig_query(apex, "TXT")
        spf_records = [r.strip('"') for r in txt_records if "v=spf1" in r.lower()]
        if not spf_records:
            self.posture_checks.append(PostureCheck("dns", "Email SPF Record", "WARN", f"No SPF record found on {apex}"))
            self.findings.append(
                Finding(
                    rule_id="DNS-MISSING-SPF",
                    title=f"Missing SPF TXT record for `{apex}`",
                    severity="MEDIUM",
                    confidence="HIGH",
                    domain="transport_dns",
                    source="passive_dns",
                    owasp_2025="A02:2025",
                    asvs_5="V13.1",
                    cwe="CWE-290",
                    location=f"DNS TXT {apex}",
                    evidence="No v=spf1 record found",
                    attack_vector="Missing SPF makes it easier for attackers to spoof phishing emails appearing to come from your domain.",
                    remediation=f"Publish an SPF record listing authorized mail senders ending in `-all` (or `v=spf1 -all` if `{apex}` never sends email).",
                    hardening_phase="P1",
                )
            )
        else:
            spf = spf_records[0]
            if "+all" in spf.lower():
                self.posture_checks.append(PostureCheck("dns", "Email SPF Record", "FAIL", f"Permissive +all in SPF: {spf}"))
                self.findings.append(
                    Finding(
                        rule_id="DNS-SPF-PERMISSIVE-ALL",
                        title=f"SPF record uses `+all` (authorizes entire internet to spoof `{apex}`)",
                        severity="HIGH",
                        confidence="HIGH",
                        domain="transport_dns",
                        source="passive_dns",
                        owasp_2025="A02:2025",
                        asvs_5="V13.1",
                        cwe="CWE-290",
                        location=f"DNS TXT {apex}",
                        evidence=spf,
                        attack_vector="`+all` explicitly permits any IP address on earth to pass SPF checks for your domain.",
                        remediation="Replace `+all` with `-all` (hard fail) or `~all` (soft fail) paired with enforced DMARC.",
                        hardening_phase="P0",
                    )
                )
            else:
                self.posture_checks.append(PostureCheck("dns", "Email SPF Record", "PASS", spf[:100]))

        # 3. DMARC record
        dmarc_records = [r.strip('"') for r in self._dig_query(f"_dmarc.{apex}", "TXT") if "v=dmarc1" in r.lower()]
        if not dmarc_records:
            self.posture_checks.append(PostureCheck("dns", "Email DMARC Record", "FAIL", f"No _dmarc.{apex} TXT record found"))
            self.findings.append(
                Finding(
                    rule_id="DNS-MISSING-DMARC",
                    title=f"Missing DMARC record (`_dmarc.{apex}`)",
                    severity="MEDIUM",
                    confidence="HIGH",
                    domain="transport_dns",
                    source="passive_dns",
                    owasp_2025="A02:2025",
                    asvs_5="V13.1",
                    cwe="CWE-290",
                    location=f"DNS TXT _dmarc.{apex}",
                    evidence="No v=DMARC1 record found",
                    attack_vector="Without DMARC, receiving mail servers have no instruction to quarantine or reject spoofed emails claiming to be from your domain.",
                    remediation=f"Publish `_dmarc.{apex}` starting with `v=DMARC1; p=quarantine; rua=mailto:dmarc@{apex}; adkim=s; aspf=s;` and move to `p=reject`.",
                    hardening_phase="P1",
                )
            )
        else:
            dmarc = dmarc_records[0]
            if re.search(r"\bp\s*=\s*none\b", dmarc, re.IGNORECASE):
                self.posture_checks.append(PostureCheck("dns", "Email DMARC Record", "WARN", f"DMARC is monitoring-only (p=none): {dmarc[:90]}"))
                self.findings.append(
                    Finding(
                        rule_id="DNS-DMARC-NONE",
                        title=f"DMARC policy on `{apex}` is set to `p=none` (monitoring only, not enforced)",
                        severity="LOW",
                        confidence="HIGH",
                        domain="transport_dns",
                        source="passive_dns",
                        owasp_2025="A02:2025",
                        asvs_5="V13.1",
                        cwe="CWE-290",
                        location=f"DNS TXT _dmarc.{apex}",
                        evidence=dmarc,
                        attack_vector="`p=none` collects reports but does not block spoofed phishing emails using your domain.",
                        remediation="Once legitimate senders pass SPF/DKIM alignment, upgrade DMARC from `p=none` to `p=quarantine` and then `p=reject`.",
                        hardening_phase="P2",
                    )
                )
            else:
                self.posture_checks.append(PostureCheck("dns", "Email DMARC Record", "PASS", dmarc[:100]))

        # 4. DNSSEC & MTA-STS
        ds = self._dig_query(apex, "DS")
        self.posture_checks.append(
            PostureCheck(
                "dns",
                "DNSSEC Signing",
                "PASS" if ds else "INFO",
                "DS record present (DNSSEC enabled)" if ds else "No DS record found (consider enabling DNSSEC at registrar/DNS provider)",
            )
        )
        mta_sts = self._dig_query(f"_mta-sts.{apex}", "TXT")
        self.posture_checks.append(
            PostureCheck(
                "dns",
                "MTA-STS (Email TLS)",
                "PASS" if mta_sts else "INFO",
                mta_sts[0][:90] if mta_sts else "Not configured (optional email transport hardening)",
            )
        )

        # 5. Dangling CNAME / Subdomain Takeover Risk Signal
        cnames = self._dig_query(host, "CNAME")
        if cnames:
            target = cnames[0].rstrip(".").lower()
            if any(sfx in target for sfx in CLOUD_TAKEOVER_SUFFIXES):
                resolved_a = self._dig_query(target, "A") or self._dig_query(target, "AAAA")
                if not resolved_a:
                    self.findings.append(
                        Finding(
                            rule_id="DNS-DANGLING-CNAME",
                            title=f"Potential dangling CNAME / subdomain takeover risk on `{host}` -> `{target}`",
                            severity="CRITICAL",
                            confidence="MEDIUM",
                            domain="transport_dns",
                            source="passive_dns",
                            owasp_2025="A02:2025",
                            asvs_5="V13.1",
                            cwe="CWE-350",
                            location=f"DNS CNAME {host}",
                            evidence=f"{host} CNAME -> {target} (no A/AAAA resolution)",
                            attack_vector="If a cloud resource pointed to by a CNAME was decommissioned, an attacker may claim that cloud hostname and serve phishing/XSS content on your domain with valid cookies.",
                            remediation=f"Immediately remove the orphaned CNAME record for `{host}` or reclaim the target service `{target}`.",
                            hardening_phase="P0",
                        )
                    )
