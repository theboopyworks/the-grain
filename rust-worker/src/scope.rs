//! Crawl scope rules and URL normalization, mirroring the Node crawler's
//! url-utils: same-site/subdomain checks, depth limit, include/exclude regex,
//! and a stable dedupe key so the same page is only queued once.
use regex::Regex;
use url::Url;

#[derive(Clone)]
pub struct Scope {
    pub host: String,
    pub allow_subdomains: bool,
    pub allow_external: bool,
    pub max_depth: Option<usize>,
    pub include: Vec<Regex>,
    pub exclude: Vec<Regex>,
    pub regex_on_full_url: bool,
    pub ignore_query: bool,
}

impl Scope {
    pub fn same_site(&self, url: &Url) -> bool {
        match url.host_str() {
            Some(h) => {
                let h = h.to_ascii_lowercase();
                h == self.host || (self.allow_subdomains && h.ends_with(&format!(".{}", self.host)))
            }
            None => false,
        }
    }

    pub fn in_scope(&self, url: &Url, depth: usize) -> bool {
        if url.scheme() != "http" && url.scheme() != "https" {
            return false;
        }
        if let Some(max) = self.max_depth {
            if depth > max {
                return false;
            }
        }
        if !self.allow_external && !self.same_site(url) {
            return false;
        }
        let target = if self.regex_on_full_url {
            url.as_str().to_string()
        } else {
            let mut p = url.path().to_string();
            if let Some(q) = url.query() {
                p.push('?');
                p.push_str(q);
            }
            p
        };
        if !self.include.is_empty() && !self.include.iter().any(|r| r.is_match(&target)) {
            return false;
        }
        if self.exclude.iter().any(|r| r.is_match(&target)) {
            return false;
        }
        true
    }

    /// Stable key for URL-level dedupe. Lowercases host, drops the fragment and a
    /// trailing slash, sorts query params, and optionally drops the query entirely.
    pub fn dedupe_key(&self, url: &Url) -> String {
        let host = url.host_str().unwrap_or("").to_ascii_lowercase();
        let mut path = url.path().trim_end_matches('/').to_string();
        if path.is_empty() {
            path = "/".into();
        }
        if self.ignore_query {
            return format!("{host}{path}");
        }
        let mut pairs: Vec<(String, String)> = url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        pairs.sort();
        if pairs.is_empty() {
            format!("{host}{path}")
        } else {
            let q: Vec<String> = pairs.into_iter().map(|(k, v)| format!("{k}={v}")).collect();
            format!("{host}{path}?{}", q.join("&"))
        }
    }
}
