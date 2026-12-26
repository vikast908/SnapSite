# Privacy Policy for SnapSite

**Last Updated:** December 26, 2026

SnapSite is a browser extension that saves web pages, or whole sites, as files you can open offline. Pages are processed on your computer. The developer does not receive any of your data.

## What SnapSite handles

When you start a save, SnapSite reads the content of the pages being saved, such as text, images, links and form entries, with their addresses and titles. It uses this only to make the file you asked for, and it stays on your computer.

The developer receives none of it. SnapSite has no analytics, no tracking, no accounts and no server of its own. Your captured pages, browsing history and settings are never sent to the developer, sold or shared.

## What is stored on your computer

- **Captured pages.** While SnapSite builds a file, it keeps the page and its images, styles and fonts in the browser's storage, and deletes them once the file is saved. If the browser closes during a capture, that copy can remain until you remove the extension.
- **Site crawls.** Pages from a crawl, and the list of addresses to visit, stay in the browser's storage until you save or delete the crawl. This lets you pause and resume.
- **The files you save.** These go to your downloads folder and are yours to keep or delete.

Removing the extension deletes everything it stored in the browser. It does not delete files you have saved.

## Settings

Your theme, capture options and blocked-site patterns are kept in the browser's sync storage. If you have turned on sync in your browser, the browser's provider (Google, for Chrome) copies them to your other signed-in computers under its own privacy policy. Captured pages are never synced.

## Connections SnapSite makes

SnapSite connects only to the sites you capture and the servers their pages use:

- **Saving a page** downloads its images, styles, fonts and media from the servers that host them.
- **Crawling a site** opens its pages in background tabs and reads its `robots.txt`.

These requests come from your browser, so those sites can see them like any other visit. Requests to the site you are capturing use your existing sign-in, so SnapSite can save pages you have access to. Pages opened during a crawl also run their own scripts, which can include that site's analytics.

## What saved files can contain

A saved file contains what the page showed you, which can include personal information, along with the page's address and the time you saved it. It can also contain text you typed into forms. Values of password fields and hidden form fields are removed.

**Redact sensitive text** in Settings is off by default. When on, it hides emails, card numbers, long tokens, form entries and most phone numbers. It does not hide names or images and can miss things, so check a file before you share it.

## Permissions

| Permission | Why SnapSite needs it |
|------------|---------|
| `activeTab`, `scripting` | Read the page you choose to capture |
| Access to all sites | Download the files a page uses from the servers that host them, read its embedded frames, and open pages during a crawl |
| `tabs` | Open and close background tabs during a crawl, and read their addresses |
| `downloads` | Save the finished file to your computer, and open your downloads folder when you ask |
| `offscreen` | Build the finished file, which Chrome does not allow in the extension's background worker |
| `storage` | Keep your settings, and whether a crawl is running |
| `unlimitedStorage` | Hold large captures in the browser until they are saved |

SnapSite reads a page only when you start a capture or a crawl.

## Limited use

SnapSite's use of information received from Google APIs adheres to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies), including the Limited Use requirements. Your data is used only to save pages for you. It is never sold, used for advertising or credit decisions, or read by the developer.

## Children's privacy

SnapSite does not knowingly collect any information from anyone, including children under 13.

## Changes to this policy

Changes will be published on this page, with a new date at the top.

## Contact

SnapSite is open source, and you can review the code at https://github.com/vikast908/SnapSite. For questions about this policy, open an issue at https://github.com/vikast908/SnapSite/issues.
