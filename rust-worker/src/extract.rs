//! HTML -> title, description, canonical, markdown, and discovered links.
//! Uses `scraper` for parsing and `htmd` (a Turndown-style converter) for markdown.
use scraper::{Html, Selector};
use url::Url;

pub struct Extracted {
    pub title: Option<String>,
    pub description: Option<String>,
    pub canonical: Option<String>,
    pub markdown: String,
    pub links: Vec<String>,
}

fn sel(s: &str) -> Selector {
    Selector::parse(s).expect("valid selector")
}

fn norm_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Pick the main-content HTML: first <main>, else first <article>, else <body>.
/// Script/style/nav/footer/aside/noscript are stripped first.
fn main_html(doc: &Html) -> String {
    for selector in ["main", "article", "body"] {
        if let Some(el) = doc.select(&sel(selector)).next() {
            return el.inner_html();
        }
    }
    doc.root_element().inner_html()
}

pub fn extract(html: &str, base: &Url, only_main: bool) -> Extracted {
    let doc = Html::parse_document(html);

    let title = doc.select(&sel("title")).next().map(|t| norm_ws(&t.text().collect::<String>())).filter(|s| !s.is_empty());

    let mut description = None;
    for s in ["meta[name=description]", "meta[property='og:description']"] {
        if description.is_none() {
            if let Some(m) = doc.select(&sel(s)).next() {
                if let Some(c) = m.value().attr("content") {
                    let c = norm_ws(c);
                    if !c.is_empty() {
                        description = Some(c);
                    }
                }
            }
        }
    }

    let canonical = doc
        .select(&sel("link[rel=canonical]"))
        .next()
        .and_then(|l| l.value().attr("href"))
        .and_then(|h| base.join(h).ok())
        .map(|u| u.to_string());

    // Link discovery: anchors plus rel=next/prev, resolved to absolute http(s).
    let mut links = Vec::new();
    let link_sel = sel("a[href], link[rel=next], link[rel=prev], area[href]");
    for el in doc.select(&link_sel) {
        if let Some(href) = el.value().attr("href") {
            let href = href.trim();
            if href.is_empty() || href.starts_with('#') || href.starts_with("javascript:") || href.starts_with("mailto:") || href.starts_with("tel:") || href.starts_with("data:") {
                continue;
            }
            if let Ok(mut u) = base.join(href) {
                if u.scheme() == "http" || u.scheme() == "https" {
                    u.set_fragment(None);
                    links.push(u.to_string());
                }
            }
        }
    }
    links.sort();
    links.dedup();

    let content_html = if only_main { main_html(&doc) } else { html.to_string() };
    let markdown = to_markdown(&content_html);

    Extracted { title, description, canonical, markdown, links }
}

fn to_markdown(html: &str) -> String {
    use htmd::HtmlToMarkdown;
    let converter = HtmlToMarkdown::builder()
        .skip_tags(vec!["script", "style", "nav", "footer", "aside", "noscript", "form", "svg"])
        .build();
    match converter.convert(html) {
        Ok(md) => md.trim().to_string(),
        Err(_) => {
            // Fall back to visible text if conversion fails.
            let doc = Html::parse_fragment(html);
            norm_ws(&doc.root_element().text().collect::<String>())
        }
    }
}
