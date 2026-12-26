# Chrome Web Store listing

Text and images for the 3.0 listing. Upload `screenshot-1` to `screenshot-3`, `promo-small-440x280.jpg` and `promo-marquee-1400x560.jpg` from this folder.

## Summary

Save web pages and whole sites offline, with their images, fonts and styles.

## Description

Save any web page and open it offline. SnapSite saves the page you are reading, or a whole site, as files that open without a connection.

SAVE A PAGE
Open the popup and click Save page. You get a ZIP folder, or one HTML file with everything inside it. SnapSite copies the page as your browser shows it, after its scripts have run and with you signed in.

SAVE A WHOLE SITE
Start from any page and SnapSite follows the links, up to 1,000 pages. Pages open in background tabs, and links between saved pages keep working offline. Pause and resume at any time, even after restarting the browser.

WHAT IS SAVED
- Complete styles, so hover effects and CSS animations keep working
- Animated drawings that loop, such as Lottie, when you save a single page
- Images, icons, backgrounds and canvases
- The fonts the page uses
- Video and audio files up to 25 MB, with captions
- Embedded frames and web components
- What you typed into forms, except passwords and hidden fields

WHAT TO EXPECT
- Scripts are removed, so menus, tabs and carousels stay as they were when you saved the page. Interactive mode keeps the scripts, but some sites break.
- Streamed video, like YouTube's, is not saved.
- During a crawl, pages are not scrolled, so parts that load on scroll can be missing.

PRIVATE
Your pages stay on your computer. There is no account, no analytics and no server. Turn on redaction to hide emails, card numbers, form entries and most phone numbers. It does not hide names or images, so check a file before you share it.

Free and open source: https://github.com/vikast908/SnapSite

Screenshots show the Lighthouse article from Wikipedia (CC BY-SA 4.0). Lighthouse photo by Walter Rademacher, edited by Lämpel (CC BY-SA 3.0). SnapSite is not connected with Wikipedia.

## Single purpose

Save web pages, one at a time or a whole site, as files the user can open offline.

## Permission justifications

| Permission | Justification |
|---|---|
| activeTab, scripting | Read the page the user chooses to save. |
| Host permissions (all sites) | Download the images, fonts and styles a page uses from the servers that host them, read its embedded frames, and open pages during a site crawl the user starts. |
| tabs | Open and close background tabs during a crawl, and read their addresses. |
| downloads | Save the finished file, and open the downloads folder. |
| offscreen | Build the finished file. A service worker cannot create the object URL a download needs. |
| storage | Keep the user's settings, and whether a crawl is running. |
| unlimitedStorage | Hold large captures in the browser until they are saved. |

Remote code: none. All scripts, styles and fonts are in the package.
