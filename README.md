# SnapSite

**Save web pages offline.** SnapSite is a browser extension that saves a page, or a whole site, as files that open without a connection.

![SnapSite Screenshot](branding/screenshot-1-capture.jpg)

## Install

SnapSite works in Chrome, Edge and other Chromium browsers. Firefox and Safari are not supported: exports rely on Chromium's offscreen documents.

1. Download or clone this repository
2. Open `chrome://extensions` and turn on Developer mode
3. Click **Load unpacked** and select the folder that contains `manifest.json`
4. Pin SnapSite in the toolbar

## Save a page

1. Open the page, click the SnapSite icon and choose **Single Page**
2. Choose a ZIP, or a single HTML file with everything inside it
3. Click **Capture page**

For a ZIP, extract it and open `index.html`:

```
├── index.html
├── assets/           (named by content hash, so each file is stored once)
└── snapsite.json     (address, title and capture time)
```

## Save a site

1. Open any page on the site, click the SnapSite icon and choose **Crawl Site**
2. Set the maximum number of pages (up to 1,000) and, if you like, paths to include or skip
3. Click **Start crawl**

Pages open in up to three muted background tabs; your current tab is not touched. You can pause and resume at any time, or save the pages captured so far. If the browser restarts, the popup offers to resume.

```
├── index.html        (list of saved pages)
├── home.html         (pages are named after their paths)
├── docs-install.html
├── ...
├── assets/           (shared by all pages)
└── snapsite.json     (address, title and capture time of each page)
```

Links between saved pages work offline.

SnapSite stays on the starting site, follows `robots.txt` unless you turn that off, waits 0.3 seconds between pages, and never opens sign-out links. Crawls use your signed-in session, so links that look like actions (`/account/delete`, `/cart/add`, `?action=remove`) are skipped too; SnapSite can only judge them by their address.

Every page opened counts towards the maximum, including pages that fail or redirect to one already saved.

## What is saved

SnapSite saves the page as rendered, on a copy, and leaves the live page unchanged apart from scrolling through it to load lazy content.

| Content | How it is saved |
|---|---|
| Stylesheets | Complete, so hover effects, media queries and CSS animations keep working. Includes styles added by scripts |
| Images | The version the browser chose, including lazy-loaded images, CSS backgrounds and SVG sprites |
| Fonts | The ones the page used; a crawl keeps every font its stylesheets mention |
| Video and audio | Files up to 25 MB, with captions. Larger videos keep a still image when one can be read |
| Canvas | As an image |
| Iframes | Their content, including frames from other sites |
| Web components | Open and closed shadow roots |
| Forms | What you typed or selected. Passwords and hidden fields are never saved |

Scripts are removed by default, and a Content Security Policy in the saved file blocks requests to the network.

### Limits

- Menus, tabs and carousels stay as they were when you saved the page. **Interactive mode** keeps the page's scripts, so they may work, but some sites break.
- Animations run by scripts are frozen.
- Endless pages are scrolled up to 50 screens. Crawled pages load in background tabs and are not scrolled, so content added on scroll may be missing.
- Streamed video is not saved.
- Canvases that contain images from other sites cannot be read.
- Browser pages such as `chrome://` and the Chrome Web Store cannot be captured.

## Settings

| Setting | Default | |
|---|---|---|
| Max Runtime | 120 seconds | Remaining downloads of a page are skipped after this |
| Concurrency | 25 | Parallel downloads |
| Max Assets | 50,000 | Files per page |
| Max ZIP Size | 2,000 MB | Applies to a whole crawl |
| Interactive mode | Off | Keeps scripts. Has no effect while redacting |
| Skip videos | Off | Saves a still image instead |
| Redact sensitive text | Off | See below |
| Blocked Sites | None | Addresses crawls must not open, one regular expression per line |

**Redaction** hides emails, card numbers, long tokens, form entries and most phone numbers, including in links and in the page's own address. Names, images and plain 10-digit numbers are not hidden. Check a file before you share it.

## Permissions

Everything happens on your computer; see the [privacy policy](PRIVACY_POLICY.md).

| Permission | Why |
|---|---|
| `activeTab`, `scripting` | Read the page you capture |
| `<all_urls>` | Download images, fonts and styles from the servers a page uses, and read its iframes |
| `tabs` | Open pages during a crawl |
| `downloads` | Save the file |
| `offscreen` | Build the file, which Chrome does not allow in a service worker |
| `storage`, `unlimitedStorage` | Keep settings, and captured pages until they are saved |

## Development

```
npm install
npm test                   # runs the real extension in Chrome
npm run benchmark          # ten live sites: similarity, offline requests, broken images
npm run benchmark:crawl    # crawl speed and broken links on a generated site
```

Set `PUPPETEER_EXECUTABLE_PATH` to test with a Chromium you already have.

Benchmark similarity is SSIM between the live page and the saved page opened offline, first screen only. Sites change, so compare builds with runs made at the same time (`EXTENSION_DIR` selects the build).
