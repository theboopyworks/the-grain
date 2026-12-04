//! SSRF guard: resolve a host and refuse private/loopback/link-local targets,
//! matching the Node net/http.js guard so the distributed engine is no weaker.
use std::net::{IpAddr, Ipv6Addr};
use url::Url;

fn is_private(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || v4.octets()[0] == 0
                // Carrier-grade NAT 100.64.0.0/10
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0xc0) == 64)
                // Benchmarking 198.18.0.0/15
                || (v4.octets()[0] == 198 && (v4.octets()[1] & 0xfe) == 18)
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || is_unique_local(v6)
                || is_link_local_v6(v6)
                || v6.segments()[0] & 0xff00 == 0xff00 // multicast
                || v6.to_ipv4_mapped().map(|m| is_private(&IpAddr::V4(m))).unwrap_or(false)
        }
    }
}

fn is_unique_local(v6: &Ipv6Addr) -> bool {
    (v6.segments()[0] & 0xfe00) == 0xfc00 // fc00::/7
}
fn is_link_local_v6(v6: &Ipv6Addr) -> bool {
    (v6.segments()[0] & 0xffc0) == 0xfe80 // fe80::/10
}

/// Resolves the URL's host and returns Ok only if every resolved address is public.
/// A DNS failure returns Ok (the fetch will fail later), matching the Node guard.
pub async fn assert_public(url: &Url, allow_local: bool) -> anyhow::Result<()> {
    if allow_local {
        return Ok(());
    }
    let scheme = url.scheme();
    if scheme != "http" && scheme != "https" {
        anyhow::bail!("blocked non-http scheme: {scheme}");
    }
    let host = url.host_str().ok_or_else(|| anyhow::anyhow!("no host"))?;

    // Literal IP?
    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_private(&ip) {
            anyhow::bail!("blocked private address: {host}");
        }
        return Ok(());
    }
    let port = url.port_or_known_default().unwrap_or(80);
    match tokio::net::lookup_host((host, port)).await {
        Ok(addrs) => {
            for a in addrs {
                if is_private(&a.ip()) {
                    anyhow::bail!("blocked private address for host {host}");
                }
            }
            Ok(())
        }
        Err(_) => Ok(()), // unresolvable: let the fetch surface the error
    }
}
