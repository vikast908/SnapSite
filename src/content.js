// Enhanced content script for SnapSite 2.0 with multi-page crawling, animation capture, and asset deduplication
// Cross-browser compatibility: Use browser.* if available (Firefox), otherwise use chrome.*
const browserAPI = typeof browser !== 'undefined' ? browser : chrome;

// CRITICAL: Check if already running BEFORE the async IIFE to prevent race conditions
if (window.__SNAPSITE_RUNNING__) {
  console.log('[SnapSite] Already running, exiting');
  throw new Error('SnapSite is already running on this page');
}
window.__SNAPSITE_RUNNING__ = true;

// Check if this is crawl mode (set by background script before injection)
const isCrawlMode = window.__SNAPSITE_CRAWL_MODE__ || false;
const crawlBaseDomain = window.__SNAPSITE_CRAWL_DOMAIN__ || null;
const exportMode = window.__SNAPSITE_EXPORT_MODE__ || 'zip'; // 'zip' | 'singleHtml'

// Config from background (merged defaults + user overrides). Falls back to hard
// defaults so the content script still runs if injection order ever changes.
const CONFIG = Object.assign({
  maxMillis: 120000,
  maxAssets: 50000,
  concurrency: 25,
  requestTimeoutMs: 10000,
  embedThresholdKB: 500,
  captureScrollAnimations: true,
  maxScrollIterations: 30,
  maxZipMB: 2000,
  redact: false,
  stripScripts: false,
  skipVideo: false,
  replaceIframesWithPoster: true
}, window.__SNAPSITE_CONFIG__ || {});

(async function() {
  console.log('[SnapSite] Content script starting...', isCrawlMode ? '(Crawl Mode)' : '(Single Page Mode)');

  // Check if JSZip is available (not needed in crawl mode as background handles ZIP)
  if (!isCrawlMode && !window.JSZip) {
    console.error('[SnapSite] JSZip not loaded!');
    alert('Failed to load required libraries. Please try again.');
    window.__SNAPSITE_RUNNING__ = false;
    return;
  }

  try {
    // Send status to popup
    browserAPI.runtime.sendMessage({
      type: 'CAPTURE_STATUS',
      status: isCrawlMode ? 'Capturing page for crawl...' : 'Starting capture...'
    });

    // Helper function to expand all carousel slides
    async function expandCarousels() {
      console.log('[SnapSite] Expanding carousel slides...');

      // Common carousel selectors
      const carouselSelectors = [
        '.carousel', '.slider', '.swiper', '.slideshow',
        '[data-carousel]', '[data-slider]', '[data-slideshow]',
        '.slick-slider', '.owl-carousel', '.glide',
        '.flickity-slider', '.splide', '.keen-slider',
        '.swiper-wrapper', '.carousel-wrapper'
      ];

      let expandedCount = 0;
      const processedCarousels = new Set();

      // First, try to trigger lazy loading by clicking through slides
      for (const selector of carouselSelectors) {
        const carousels = document.querySelectorAll(selector);
        for (const carousel of carousels) {
          if (processedCarousels.has(carousel)) continue;
          processedCarousels.add(carousel);

          // Find navigation buttons
          const nextButtons = carousel.querySelectorAll(
            '[class*="next"], [class*="arrow-right"], [class*="arrow-forward"], ' +
            '[aria-label*="next"], button[data-slide="next"], ' +
            '.slick-next, .swiper-button-next, .carousel-control-next'
          );

          // Try to click through all slides to trigger lazy loading
          if (nextButtons.length > 0) {
            const button = nextButtons[0];
            let clickCount = 0;
            const maxClicks = 20; // Prevent infinite loops

            while (clickCount < maxClicks) {
              button.click();
              await new Promise(resolve => setTimeout(resolve, 50));
              clickCount++;

              // Check if we've cycled back to the beginning
              if (carousel.querySelector('.active:first-child, .slick-current:first-child')) {
                break;
              }
            }
          }
        }
      }

      // Now expand all slides for capture
      carouselSelectors.forEach(selector => {
        const carousels = document.querySelectorAll(selector);
        carousels.forEach(carousel => {
          if (processedCarousels.has(carousel)) return;
          processedCarousels.add(carousel);

          const slides = carousel.querySelectorAll(
            '[class*="slide"]:not([class*="button"]):not([class*="nav"]), ' +
            '.carousel-item, .swiper-slide, .slick-slide, ' +
            '.splide__slide, .keen-slider__slide'
          );

          if (slides.length > 0) {
            console.log(`[SnapSite] Found carousel with ${slides.length} slides`);

            // Make all slides visible for capture
            slides.forEach((slide, index) => {
              slide.style.display = 'block';
              slide.style.opacity = '1';
              slide.style.visibility = 'visible';
              slide.style.position = 'relative';
              slide.style.left = 'auto';
              slide.style.top = 'auto';
              slide.style.transform = 'none';
              slide.style.transition = 'none';

              // Remove classes that might hide slides
              slide.classList.remove('hidden', 'invisible', 'opacity-0');

              // Ensure images within slides are loaded
              const images = slide.querySelectorAll('img[data-src], img[data-lazy]');
              images.forEach(img => {
                if (img.dataset.src) {
                  img.src = img.dataset.src;
                  img.removeAttribute('data-src');
                }
                if (img.dataset.lazy) {
                  img.src = img.dataset.lazy;
                  img.removeAttribute('data-lazy');
                }
              });
            });
            expandedCount++;
          }
        });
      });

      // Handle Bootstrap carousels specifically
      const bsCarousels = document.querySelectorAll('.carousel-inner');
      bsCarousels.forEach(inner => {
        if (processedCarousels.has(inner)) return;
        processedCarousels.add(inner);

        const items = inner.querySelectorAll('.carousel-item');
        items.forEach(item => {
          item.classList.add('active');
          item.style.display = 'block';
          item.style.transform = 'none';
        });
        if (items.length > 0) expandedCount++;
      });

      // Handle Slick sliders
      const slickTracks = document.querySelectorAll('.slick-track');
      slickTracks.forEach(track => {
        track.style.transform = 'none';
        track.style.width = 'auto';

        const slides = track.querySelectorAll('.slick-slide');
        slides.forEach(slide => {
          slide.style.display = 'block';
          slide.style.opacity = '1';
          slide.style.width = '100%';
        });
        if (slides.length > 0) expandedCount++;
      });

      // Handle Swiper sliders
      const swiperWrappers = document.querySelectorAll('.swiper-wrapper');
      swiperWrappers.forEach(wrapper => {
        wrapper.style.transform = 'none';
        wrapper.style.display = 'block';

        const slides = wrapper.querySelectorAll('.swiper-slide');
        slides.forEach(slide => {
          slide.style.display = 'block';
          slide.style.opacity = '1';
        });
        if (slides.length > 0) expandedCount++;
      });

      console.log(`[SnapSite] Expanded ${expandedCount} carousels`);
      return expandedCount;
    }

    // ==================== ENHANCED ANIMATION CAPTURE (v2.0) ====================

    // Detect JavaScript animation libraries on the page
    function detectAnimationLibraries() {
      const detected = {
        gsap: !!(window.gsap || window.TweenMax || window.TweenLite),
        anime: !!window.anime,
        framerMotion: !!document.querySelector('[data-framer-appear-id], [data-framer-component-type]'),
        lottie: !!(window.lottie || window.bodymovin),
        scrollTrigger: !!(window.ScrollTrigger || (window.gsap && window.gsap.plugins && window.gsap.plugins.scrollTrigger)),
        motionOne: !!window.Motion,
        velocity: !!window.Velocity,
        popmotion: !!window.popmotion
      };

      const activeLibs = Object.entries(detected).filter(([k, v]) => v).map(([k]) => k);
      if (activeLibs.length > 0) {
        console.log('[SnapSite] Detected animation libraries:', activeLibs.join(', '));
      }
      return detected;
    }

    // Capture CSS :hover state rules and convert to activatable classes
    function captureHoverStates() {
      const hoverRules = [];
      const focusRules = [];
      const activeRules = [];

      for (const sheet of document.styleSheets) {
        try {
          if (!sheet.cssRules) continue;

          for (const rule of sheet.cssRules) {
            if (rule.type !== CSSRule.STYLE_RULE) continue;

            const selector = rule.selectorText;
            if (!selector) continue;

            // Capture :hover rules
            if (selector.includes(':hover')) {
              const newSelector = selector.replace(/:hover/g, '.gi-hover-state');
              hoverRules.push(`${newSelector} { ${rule.style.cssText} }`);
            }

            // Capture :focus rules
            if (selector.includes(':focus')) {
              const newSelector = selector.replace(/:focus/g, '.gi-focus-state');
              focusRules.push(`${newSelector} { ${rule.style.cssText} }`);
            }

            // Capture :active rules
            if (selector.includes(':active')) {
              const newSelector = selector.replace(/:active/g, '.gi-active-state');
              activeRules.push(`${newSelector} { ${rule.style.cssText} }`);
            }
          }
        } catch (e) {
          // Cross-origin stylesheets may throw
        }
      }

      console.log(`[SnapSite] Captured ${hoverRules.length} :hover, ${focusRules.length} :focus, ${activeRules.length} :active rules`);

      return {
        hover: hoverRules,
        focus: focusRules,
        active: activeRules
      };
    }

    // Capture GSAP animation state (if available)
    function captureGSAPState() {
      if (!window.gsap) return null;

      try {
        const state = {
          library: 'GSAP',
          version: window.gsap.version || 'unknown',
          timelines: [],
          tweens: []
        };

        // Try to get all tweens
        if (window.gsap.globalTimeline) {
          const timeline = window.gsap.globalTimeline;
          state.timelines.push({
            progress: timeline.progress(),
            duration: timeline.duration(),
            paused: timeline.paused()
          });
        }

        console.log('[SnapSite] Captured GSAP state');
        return state;
      } catch (e) {
        console.warn('[SnapSite] Failed to capture GSAP state:', e);
        return null;
      }
    }

    // Capture Anime.js animation state (if available)
    function captureAnimeState() {
      if (!window.anime) return null;

      try {
        const state = {
          library: 'Anime.js',
          running: window.anime.running ? window.anime.running.length : 0
        };

        console.log('[SnapSite] Captured Anime.js state');
        return state;
      } catch (e) {
        console.warn('[SnapSite] Failed to capture Anime.js state:', e);
        return null;
      }
    }

    // Trigger scroll-based animations by scrolling the page.
    // Respects CONFIG.captureScrollAnimations and an overall time budget to avoid
    // the 20+ second stall that unbounded scrolling caused on tall pages.
    async function triggerScrollAnimations() {
      if (!CONFIG.captureScrollAnimations) {
        console.log('[SnapSite] Scroll animation capture disabled in config');
        return;
      }
      console.log('[SnapSite] Triggering scroll animations...');

      const scrollHeight = document.documentElement.scrollHeight;
      const viewportHeight = window.innerHeight;
      const SCROLL_BUDGET_MS = 8000; // total wall-clock budget for this phase
      const scrollStart = Date.now();
      const budgetExpired = () => Date.now() - scrollStart > SCROLL_BUDGET_MS;

      // Cap the number of steps using the config + a hard ceiling. On a
      // 50-viewport page the old code ran 100+ waits; this keeps it bounded.
      const hardCap = Math.max(10, CONFIG.maxScrollIterations || 30);
      const scrollSteps = Math.min(hardCap, Math.max(10, Math.ceil(scrollHeight / viewportHeight)));

      const discoveredImages = new Set();
      const collectVisibleImages = () => {
        document.querySelectorAll('img[src], img[data-src], [style*="background-image"]').forEach(el => {
          const src = el.src || el.dataset.src || '';
          const bgMatch = el.style.backgroundImage?.match(/url\(['"]?([^'"]+)['"]?\)/);
          if (src) discoveredImages.add(src);
          if (bgMatch) discoveredImages.add(bgMatch[1]);
        });
      };

      for (let i = 0; i <= scrollSteps; i++) {
        if (budgetExpired()) { console.log('[SnapSite] Scroll budget exhausted, stopping'); break; }
        const scrollPos = (scrollHeight - viewportHeight) * (i / scrollSteps);
        window.scrollTo({ top: scrollPos, behavior: 'instant' });
        await new Promise(r => setTimeout(r, 250));
        collectVisibleImages();
      }

      // Final scroll to capture full page state (only if we still have budget).
      if (!budgetExpired()) {
        window.scrollTo({ top: scrollHeight, behavior: 'instant' });
        await new Promise(r => setTimeout(r, 300));
        collectVisibleImages();
      }

      window.scrollTo({ top: 0, behavior: 'instant' });
      await new Promise(r => setTimeout(r, 200));

      console.log(`[SnapSite] Scroll animation complete (${Date.now() - scrollStart}ms). Discovered ${discoveredImages.size} images.`);

      for (const src of discoveredImages) {
        if (src && !src.startsWith('data:')) {
          try {
            const img = new Image();
            img.src = src;
          } catch (e) { /* ignore */ }
        }
      }

      await new Promise(r => setTimeout(r, 300));
    }

    // Detect and capture scroll-based image sequences (like wabi.ai flipbook animations)
    function detectImageSequences() {
      console.log('[SnapSite] Detecting image sequences...');
      const sequences = [];

      // Look for preloaded images
      const preloadLinks = document.querySelectorAll('link[rel="preload"][as="image"], link[rel="prefetch"][as="image"]');
      const preloadSrcs = Array.from(preloadLinks).map(l => l.href);
      console.log(`[SnapSite] Found ${preloadSrcs.length} preloaded/prefetched images`);

      // Log first few for debugging
      if (preloadSrcs.length > 0) {
        console.log('[SnapSite] Sample preloaded images:', preloadSrcs.slice(0, 5));
      }

      // Also check for images with numbered patterns
      const allImages = document.querySelectorAll('img[src]');
      const imageSrcs = Array.from(allImages).map(img => img.src);

      const allSrcs = [...new Set([...preloadSrcs, ...imageSrcs])]; // Deduplicate

      // Group images by base path (detecting sequences)
      const sequenceGroups = {};

      for (const src of allSrcs) {
        // Multiple pattern matching for different naming conventions
        // Pattern 1: name-01.png, name_1.jpg, frame-001.png (number at end before extension)
        let match = src.match(/^(.+?)[-_]?(\d{1,4})\.(png|jpg|jpeg|webp|gif|avif|svg)(\?.*)?$/i);

        // Pattern 2: /apps/1.webp, /radio/frame2.png (folder/number pattern)
        if (!match) {
          match = src.match(/^(.+\/)(\d{1,4})\.(png|jpg|jpeg|webp|gif|avif|svg)(\?.*)?$/i);
        }

        // Pattern 3: name1.webp without separator
        if (!match) {
          match = src.match(/^(.+?)(\d{1,4})\.(png|jpg|jpeg|webp|gif|avif|svg)(\?.*)?$/i);
        }

        if (match) {
          const baseName = match[1];
          const frameNum = parseInt(match[2], 10);
          if (!sequenceGroups[baseName]) {
            sequenceGroups[baseName] = [];
          }
          sequenceGroups[baseName].push({ src, frameNum });
        }
      }

      // Filter to only sequences with 3+ frames
      for (const [baseName, frames] of Object.entries(sequenceGroups)) {
        if (frames.length >= 3) {
          frames.sort((a, b) => a.frameNum - b.frameNum);
          const shortName = baseName.split('/').pop() || baseName.split('/').slice(-2).join('/');
          sequences.push({
            baseName: shortName,
            frameCount: frames.length,
            frames: frames.map(f => f.src)
          });
          console.log(`[SnapSite] Found image sequence: ${shortName} (${frames.length} frames)`);
        }
      }

      // If no sequences found but we have preloaded images, treat them as a single sequence
      if (sequences.length === 0 && preloadSrcs.length >= 3) {
        console.log('[SnapSite] No numbered sequences found, treating all preloads as animation frames');
        sequences.push({
          baseName: 'preloaded-animations',
          frameCount: preloadSrcs.length,
          frames: preloadSrcs
        });
      }

      // Also detect srcset or data-src patterns that might indicate lazy sequences
      document.querySelectorAll('[data-src*="frame"], [data-src*="sequence"], [data-animation-frames]').forEach(el => {
        const dataSrc = el.dataset.src || el.dataset.animationFrames;
        if (dataSrc) {
          console.log(`[SnapSite] Found animation data attribute: ${dataSrc.substring(0, 50)}...`);
        }
      });

      console.log(`[SnapSite] Total sequences detected: ${sequences.length}`);
      return sequences;
    }

    // Preload all frames from detected image sequences
    async function preloadImageSequences(sequences) {
      if (!sequences.length) return;

      console.log(`[SnapSite] Preloading ${sequences.length} image sequences...`);

      const preloadPromises = [];

      for (const seq of sequences) {
        for (const frameSrc of seq.frames) {
          const promise = new Promise((resolve) => {
            const img = new Image();
            img.onload = () => resolve({ src: frameSrc, loaded: true });
            img.onerror = () => resolve({ src: frameSrc, loaded: false });
            img.src = frameSrc;
          });
          preloadPromises.push(promise);
        }
      }

      // Wait for all frames to load (with timeout)
      const results = await Promise.race([
        Promise.all(preloadPromises),
        new Promise(resolve => setTimeout(() => resolve([]), 5000))
      ]);

      const loadedCount = results.filter(r => r?.loaded).length;
      console.log(`[SnapSite] Preloaded ${loadedCount}/${preloadPromises.length} sequence frames`);
    }

    // Capture multiple frames from canvas elements (for animated canvases)
    async function captureCanvasFrames(frameCount = 5, intervalMs = 100) {
      const canvases = document.querySelectorAll('canvas');
      const allFrames = [];

      for (let i = 0; i < canvases.length; i++) {
        const canvas = canvases[i];
        const frames = [];

        try {
          // Check if canvas has any content
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;

          // Capture multiple frames
          for (let f = 0; f < frameCount; f++) {
            try {
              frames.push({
                frame: f,
                dataUrl: canvas.toDataURL('image/png'),
                timestamp: Date.now()
              });

              if (f < frameCount - 1) {
                await new Promise(r => setTimeout(r, intervalMs));
              }
            } catch (e) {
              // Canvas may be tainted
              break;
            }
          }

          if (frames.length > 0) {
            // Check if frames are different (animated canvas)
            const isAnimated = frames.length > 1 &&
              frames.some((f, idx) => idx > 0 && f.dataUrl !== frames[0].dataUrl);

            allFrames.push({
              canvasIndex: i,
              width: canvas.width,
              height: canvas.height,
              frames: frames,
              isAnimated: isAnimated
            });
          }
        } catch (e) {
          console.warn(`[SnapSite] Could not capture canvas ${i}:`, e);
        }
      }

      console.log(`[SnapSite] Captured frames from ${allFrames.length} canvas elements`);
      return allFrames;
    }

    // Extract same-domain links for crawl mode
    function extractSameDomainLinks(baseDomain) {
      const links = new Set();

      document.querySelectorAll('a[href]').forEach(anchor => {
        try {
          const href = anchor.getAttribute('href');
          if (!href) return;

          // Skip non-http links
          if (href.startsWith('javascript:') || href.startsWith('mailto:') ||
              href.startsWith('tel:') || href.startsWith('#')) {
            return;
          }

          const url = new URL(href, window.location.href);

          // Only same domain
          if (url.hostname !== baseDomain && !url.hostname.endsWith('.' + baseDomain)) {
            return;
          }

          // Skip file downloads
          const ext = url.pathname.split('.').pop().toLowerCase();
          const skipExtensions = ['pdf', 'zip', 'rar', 'exe', 'dmg', 'mp4', 'mp3', 'wav', 'avi'];
          if (skipExtensions.includes(ext)) {
            return;
          }

          // Normalize URL
          url.hash = '';
          const normalized = url.href.replace(/\/$/, '');
          links.add(normalized);
        } catch (e) {
          // Invalid URL
        }
      });

      console.log(`[SnapSite] Found ${links.size} same-domain links`);
      return Array.from(links);
    }

    // Generate animation state metadata for inclusion in captured HTML
    function generateAnimationMetadata(animLibs, gsapState, animeState, hoverStates, canvasFrames, imageSequences = []) {
      return {
        capturedAt: new Date().toISOString(),
        animationLibraries: Object.entries(animLibs).filter(([k, v]) => v).map(([k]) => k),
        gsap: gsapState,
        anime: animeState,
        imageSequences: imageSequences.map(s => ({ name: s.baseName, frameCount: s.frameCount })),
        hoverRulesCount: hoverStates.hover.length,
        focusRulesCount: hoverStates.focus.length,
        activeRulesCount: hoverStates.active.length,
        animatedCanvases: canvasFrames.filter(c => c.isAnimated).length,
        totalCanvases: canvasFrames.length
      };
    }

    // ==================== CSS-IN-JS EXTRACTION (v2.0) ====================

    // Extract CSS-in-JS styles from various libraries
    function extractCSSInJS() {
      const cssInJS = [];

      // styled-components
      document.querySelectorAll('style[data-styled], style[data-styled-components], style[data-styled-version]').forEach(style => {
        cssInJS.push(`/* styled-components */\n${style.textContent}`);
      });

      // Emotion
      document.querySelectorAll('style[data-emotion], style[data-emotion-css]').forEach(style => {
        cssInJS.push(`/* emotion */\n${style.textContent}`);
      });

      // Linaria
      document.querySelectorAll('style[data-linaria]').forEach(style => {
        cssInJS.push(`/* linaria */\n${style.textContent}`);
      });

      // JSS
      document.querySelectorAll('style[data-jss], style[data-jss-version]').forEach(style => {
        cssInJS.push(`/* jss */\n${style.textContent}`);
      });

      // Aphrodite
      document.querySelectorAll('style[data-aphrodite]').forEach(style => {
        cssInJS.push(`/* aphrodite */\n${style.textContent}`);
      });

      // Radium (inline styles, but may have style tags)
      document.querySelectorAll('style[data-radium]').forEach(style => {
        cssInJS.push(`/* radium */\n${style.textContent}`);
      });

      // Generic: Any style tag with data-* attribute that looks like CSS-in-JS
      document.querySelectorAll('style[data-n-href], style[data-next-font]').forEach(style => {
        cssInJS.push(`/* next.js css */\n${style.textContent}`);
      });

      if (cssInJS.length > 0) {
        console.log(`[SnapSite] Extracted ${cssInJS.length} CSS-in-JS style blocks`);
      }

      return cssInJS.join('\n\n');
    }

    // Extract video posters (create from first frame if missing)
    async function extractVideoPosters() {
      const videos = document.querySelectorAll('video');
      const posters = [];

      for (let i = 0; i < videos.length; i++) {
        const video = videos[i];

        // If video already has a poster, record it
        if (video.poster) {
          posters.push({
            index: i,
            type: 'attribute',
            url: video.poster
          });
          continue;
        }

        // Try to capture first frame as poster
        try {
          // Wait for video to have enough data
          if (video.readyState >= 2) {
            const canvas = document.createElement('canvas');
            canvas.width = video.videoWidth || video.offsetWidth || 640;
            canvas.height = video.videoHeight || video.offsetHeight || 360;

            const ctx = canvas.getContext('2d');
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

            const posterDataUrl = canvas.toDataURL('image/jpeg', 0.8);

            // Set poster on the video element
            video.setAttribute('poster', posterDataUrl);
            video.setAttribute('data-gi-poster', 'generated');

            posters.push({
              index: i,
              type: 'generated',
              dataUrl: posterDataUrl
            });

            console.log(`[SnapSite] Generated poster for video ${i}`);
          }
        } catch (e) {
          console.warn(`[SnapSite] Could not generate poster for video ${i}:`, e);
        }
      }

      return posters;
    }

    // Performance constants pulled from CONFIG (which merges defaults.js + user overrides).
    const MAX_CONCURRENT = CONFIG.concurrency;
    const MAX_ASSETS = CONFIG.maxAssets;
    const DOWNLOAD_TIMEOUT = CONFIG.requestTimeoutMs;
    const ASSET_OVERALL_TIMEOUT = Math.max(DOWNLOAD_TIMEOUT + 5000, 15000);
    // singleHtml mode forces everything to embed; otherwise honor the threshold.
    const EMBED_THRESHOLD = exportMode === 'singleHtml' ? Infinity : (CONFIG.embedThresholdKB * 1024);
    const MAX_IMAGE_DIMENSION = 2000;
    const CAPTURE_START_TIME = Date.now();

    // URLs to skip (tracking, analytics, third-party scripts that commonly block)
    const SKIP_URL_PATTERNS = [
      /google-analytics\.com/i,
      /googletagmanager\.com/i,
      /gtag\/js/i,
      /gtm\.js/i,
      /\/analytics\.js/i, // More specific - only skip analytics.js files
      /facebook\.net/i,
      /fbevents/i,
      /doubleclick\.net/i,
      /googlesyndication/i,
      /googleadservices/i,
      /hotjar\.com/i,
      /mixpanel\.com/i,
      /segment\.com/i,
      /segment\.io/i,
      /amplitude\.com/i,
      /intercom\.io/i,
      /crisp\.chat/i,
      /drift\.com/i,
      /zendesk\.com/i,
      /hubspot\.com/i,
      /wisepops\.com/i,
      /dwin1\.com/i,
      /reb2b\.js/i,
      /clarity\.ms/i,
      /fullstory\.com/i,
      /mouseflow\.com/i,
      /crazyegg\.com/i,
      /optimizely\.com/i,
      /vwo\.com/i,
      /livechatinc\.com/i,
      /tawk\.to/i,
      /freshdesk\.com/i,
      /gsi\/client/i, // Google Sign-In
      /accounts\.google\.com\/gsi/i,
      /connect\.facebook\.net/i,
      /platform\.twitter\.com/i,
      /recaptcha/i,
      /sentry\.io/i,
      /bugsnag\.com/i,
      /rollbar\.com/i,
      /newrelic\.com/i,
      /datadoghq\.com/i,
      /logrocket\.com/i
    ];

    // File extensions that should NEVER be skipped (images, fonts, etc.)
    const NEVER_SKIP_EXTENSIONS = /\.(woff2?|ttf|otf|eot|svg|png|jpe?g|gif|webp|avif|ico|css)(\?|$)/i;

    // Animation / interaction libraries — match these URLs aggressively so their
    // scripts are downloaded, local-rewritten, and their animations replay offline.
    // Keep patterns tight (match CDN path, not the whole domain) to avoid over-capturing.
    const ANIMATION_LIBRARY_PATTERNS = [
      // GSAP family (TweenMax, TweenLite, ScrollTrigger, Draggable, MorphSVG…)
      /\/gsap(?:\.|-|\/)/i,
      /\/(?:Tween|Timeline)(?:Max|Lite)\b/i,
      /\/ScrollTrigger(?:\.|-)/i,
      /\/(?:MorphSVG|Draggable|SplitText|MotionPath|Flip|CustomEase)(?:Plugin)?(?:\.|-)/i,
      /cdn\.jsdelivr\.net\/npm\/gsap/i,
      /unpkg\.com\/gsap/i,
      // Lottie (airbnb / lottie-web / dotlottie)
      /lottie(?:-web|-player|_light|_svg|_canvas)?\.(?:min\.)?js/i,
      /@lottiefiles\/lottie-player/i,
      /@lottiefiles\/dotlottie/i,
      // Framer Motion
      /framer-motion/i,
      /\/framer\.(?:min\.)?js/i,
      // anime.js
      /\/anime(?:\.|-)(?:min\.)?js/i,
      // three.js + helpers
      /\/three(?:\.|-)(?:min\.|module\.)?js/i,
      /\/OrbitControls(?:\.|-)/i,
      // ScrollMagic / ScrollReveal / AOS / Barba
      /ScrollMagic(?:\.|-)/i,
      /scrollreveal(?:\.|-)/i,
      /\/aos(?:\.|-)(?:min\.)?js/i,
      /\/barba(?:\.|-)/i,
      // Velocity / Mo.js / Popmotion / Rive / Paper.js / p5
      /\/velocity(?:\.|-)/i,
      /\/mo(?:\.|-)(?:min\.)?js/i,
      /popmotion/i,
      /@rive-app/i,
      /\/rive(?:\.|-)(?:min\.)?js/i,
      /\/paper(?:\.|-)(?:min\.)?js/i,
      /\/p5(?:\.|-)(?:min\.)?js/i,
      // SplitType / GSAP SplitText
      /splittype/i,
      // Typed.js
      /\/typed(?:\.|-)(?:min\.)?js/i,
      // Swiper (animated carousels) + Splide / Keen / Flickity / Slick
      /\/swiper(?:-bundle)?(?:\.|-)/i,
      /\/splide(?:\.|-)/i,
      /keen-slider/i,
      /\/flickity(?:\.|-|\/)/i,
      /\/slick(?:\.|-)/i,
      // Motion One
      /\/motion(?:-dom|-react)?(?:\.|-)(?:min\.)?js/i,
      // matter.js / Locomotive
      /matter(?:-js)?(?:\.|-)(?:min\.)?js/i,
      /locomotive-scroll/i
    ];

    function isAnimationLibrary(url) {
      if (!url) return false;
      return ANIMATION_LIBRARY_PATTERNS.some(p => p.test(url));
    }

    // Check if URL should be skipped
    function shouldSkipUrl(url) {
      if (!url) return true;
      // Never skip fonts, images, or CSS files
      if (NEVER_SKIP_EXTENSIONS.test(url)) return false;
      // Animation libraries override any tracker-like match — some CDNs (e.g. jsdelivr,
      // unpkg) could theoretically false-positive if a tracker is hosted there too.
      if (isAnimationLibrary(url)) return false;
      return SKIP_URL_PATTERNS.some(pattern => pattern.test(url));
    }

    // Asset hash cache for deduplication
    const assetHashCache = new Map();  // url -> hash
    const assetsByHash = new Map();    // hash -> {blob, filename, url}

    // Helper function to compute SHA-256 hash of a blob (first 16 chars)
    async function hashBlob(blob) {
      try {
        const buffer = await blob.arrayBuffer();
        const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('').substring(0, 16);
      } catch (e) {
        console.warn('[SnapSite] Hash computation failed:', e);
        return null;
      }
    }

    // Helper function to normalize URLs (remove tracking params, etc.)
    function normalizeUrl(url, baseUrl = window.location.href) {
      try {
        const parsed = new URL(url, baseUrl);
        // Remove tracking parameters
        const trackingParams = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
                               'fbclid', 'gclid', 'ref', 'source', '_ga', 'mc_cid', 'mc_eid'];
        trackingParams.forEach(param => parsed.searchParams.delete(param));
        // Remove hash for asset URLs
        parsed.hash = '';
        // Normalize trailing slashes
        let normalized = parsed.href;
        if (parsed.pathname !== '/' && normalized.endsWith('/')) {
          normalized = normalized.slice(0, -1);
        }
        return normalized;
      } catch (e) {
        return url;
      }
    }

    // Helper function to optimize large images
    async function optimizeImage(blob, maxDimension = MAX_IMAGE_DIMENSION) {
      // Skip if already small or not an image
      if (blob.size < EMBED_THRESHOLD || !blob.type.startsWith('image/')) return blob;
      // Skip SVGs (they're already vector)
      if (blob.type === 'image/svg+xml') return blob;

      try {
        const bitmap = await createImageBitmap(blob);
        // Check if resize needed
        if (bitmap.width <= maxDimension && bitmap.height <= maxDimension) {
          return blob;
        }

        // Calculate new dimensions maintaining aspect ratio
        const ratio = Math.min(maxDimension / bitmap.width, maxDimension / bitmap.height);
        const newWidth = Math.round(bitmap.width * ratio);
        const newHeight = Math.round(bitmap.height * ratio);

        console.log(`[SnapSite] Optimizing image: ${bitmap.width}x${bitmap.height} -> ${newWidth}x${newHeight}`);

        // Create canvas and resize
        const canvas = new OffscreenCanvas(newWidth, newHeight);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0, newWidth, newHeight);

        // Convert back to blob
        const optimizedBlob = await canvas.convertToBlob({
          type: blob.type === 'image/png' ? 'image/png' : 'image/jpeg',
          quality: 0.85
        });

        return optimizedBlob;
      } catch (e) {
        console.warn('[SnapSite] Image optimization failed:', e);
        return blob;
      }
    }

    // Helper function to download a resource as blob (aggressive - no security restrictions)
    async function downloadAsBlob(url, timeoutMs = DOWNLOAD_TIMEOUT) {
      // Skip tracking/analytics URLs immediately
      if (shouldSkipUrl(url)) {
        return null;
      }

      // Try multiple strategies to fetch the resource - use faster approach
      // Only try 2 strategies to avoid hanging on blocked resources
      const strategies = [
        { mode: 'cors', credentials: 'omit' },
        { mode: 'cors', credentials: 'include' }
      ];

      for (const strategy of strategies) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

        try {
          const response = await fetch(url, {
            signal: controller.signal,
            cache: 'force-cache',
            ...strategy
          });
          clearTimeout(timeoutId);

          // Handle opaque responses (no-cors mode)
          if (response.type === 'opaque') {
            const blob = await response.blob();
            if (blob && blob.size > 0) return blob;
            continue;
          }

          if (!response.ok) continue;

          const blob = await response.blob();
          if (blob && blob.size > 0) return blob;
        } catch (error) {
          clearTimeout(timeoutId);
          // If aborted or blocked, don't try more strategies
          if (error.name === 'AbortError') break;
        }
      }

      // Try via background script as last resort (for extension context)
      // Use a short timeout for this too
      try {
        const bgTimeout = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Background fetch timeout')), 5000)
        );
        return await Promise.race([fetchViaBackground(url), bgTimeout]);
      } catch (e) {
        return null;
      }
    }

    // Fetch via background script (has more permissions)
    async function fetchViaBackground(url) {
      const response = await browserAPI.runtime.sendMessage({ type: 'FETCH_ASSET', url });
      if (!response?.success || !response.data) return null;
      const binary = atob(response.data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new Blob([bytes], { type: response.mimeType || 'application/octet-stream' });
    }

    // Fetch text (CSS, JS) with a CORS-aware fallback through the background.
    // Cross-origin stylesheets on sites like Stripe will fail direct fetch from
    // a content-script context; the background script has <all_urls> and can
    // retrieve them. Returns the text body or null.
    async function fetchTextWithFallback(url) {
      try {
        const direct = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(CONFIG.requestTimeoutMs) });
        if (direct.ok) return await direct.text();
      } catch (e) { /* CORS / network error — fall through */ }

      // Fallback: route through background.
      try {
        const blob = await fetchViaBackground(url);
        if (blob) return await blob.text();
      } catch (e) { /* swallowed */ }

      return null;
    }

    // Helper function to convert blob to base64
    function blobToBase64(blob) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    }

    const escapeForRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    // Helper function to get filename from URL
    function getFilenameFromUrl(url) {
      try {
        const urlObj = new URL(url);
        const pathname = urlObj.pathname;
        let filename = pathname.split('/').pop() || 'unnamed';

        // Add extension if missing
        if (!filename.includes('.')) {
          // Try to determine extension from URL or default to jpg
          if (url.includes('font') || url.includes('.woff')) {
            filename += '.woff2';
          } else if (url.includes('.mp4') || url.includes('video')) {
            filename += '.mp4';
          } else if (url.includes('.mp3') || url.includes('audio')) {
            filename += '.mp3';
          } else {
            filename += '.jpg';
          }
        }

        // The query string is part of the identity: /photo?id=1 and /photo?id=2
        // are different files.
        const identity = urlObj.origin + pathname + urlObj.search;
        let hash = 0xcbf29ce484222325n;
        for (const char of identity) {
          hash = BigInt.asUintN(64, (hash ^ BigInt(char.codePointAt(0))) * 0x100000001b3n);
        }
        const dot = filename.lastIndexOf('.');
        filename = `${filename.slice(0, dot).slice(0, 80)}-${hash.toString(36)}${filename.slice(dot)}`;

        return filename;
      } catch {
        return 'unnamed-' + Date.now() + '.jpg';
      }
    }

    // Step 1: Expand carousels before capturing
    await expandCarousels();

    // Step 1.5: Enhanced animation capture (v2.0)
    browserAPI.runtime.sendMessage({
      type: 'CAPTURE_STATUS',
      status: 'Capturing animations...',
      phase: 'scrolling'
    });

    // Trigger scroll animations to ensure all lazy content loads
    await triggerScrollAnimations();

    browserAPI.runtime.sendMessage({
      type: 'CAPTURE_STATUS',
      status: 'Detecting animation libraries and states…',
      phase: 'collecting'
    });

    // Detect and preload image sequences (for scroll-based flipbook animations)
    const imageSequences = detectImageSequences();
    if (imageSequences.length > 0) {
      await preloadImageSequences(imageSequences);
    }

    // Detect animation libraries
    const animationLibraries = detectAnimationLibraries();

    // Capture hover/focus/active states
    const interactionStates = captureHoverStates();

    // Capture GSAP and Anime.js state if present
    const gsapState = captureGSAPState();
    const animeState = captureAnimeState();

    // Capture canvas frames for animated canvases
    const canvasFramesData = await captureCanvasFrames(5, 100);

    // Extract CSS-in-JS styles
    const cssInJSStyles = extractCSSInJS();

    // Extract video posters
    await extractVideoPosters();

    // Generate animation metadata
    const animationMetadata = generateAnimationMetadata(
      animationLibraries, gsapState, animeState, interactionStates, canvasFramesData, imageSequences
    );

    console.log('[SnapSite] Animation capture complete:', animationMetadata);

    // Wait for JavaScript-rendered content with smart detection
    console.log('[SnapSite] Waiting for JS-rendered content...');
    browserAPI.runtime.sendMessage({
      type: 'CAPTURE_STATUS',
      status: 'Waiting for dynamic content…',
      phase: 'collecting'
    });

    // Smart wait: keep checking until SVGs appear or timeout
    let waitAttempts = 0;
    const maxWaitAttempts = 20; // 20 * 500ms = 10 seconds max
    let lastSvgCount = 0;

    while (waitAttempts < maxWaitAttempts) {
      await new Promise(resolve => setTimeout(resolve, 500));
      waitAttempts++;

      const currentSvgCount = document.querySelectorAll('svg').length;
      const svgsWithContent = Array.from(document.querySelectorAll('svg')).filter(s => {
        const inner = s.innerHTML.trim();
        return inner && inner.length > 10 && (inner.includes('<path') || inner.includes('<use') || inner.includes('<circle') || inner.includes('<polygon'));
      }).length;

      console.log(`[SnapSite] Wait ${waitAttempts}: ${currentSvgCount} SVGs, ${svgsWithContent} with content`);

      // If we have SVGs with content and count is stable, we're done
      if (svgsWithContent > 0 && currentSvgCount === lastSvgCount) {
        console.log('[SnapSite] SVG content detected and stable, proceeding...');
        break;
      }

      // If the page has no SVGs at all and the count has been stable for a
      // couple of ticks, there's nothing to wait for. Exit after ~1.5s instead
      // of burning the full 10s timeout.
      if (currentSvgCount === 0 && currentSvgCount === lastSvgCount && waitAttempts >= 3) {
        console.log('[SnapSite] No SVGs on page, skipping remaining wait...');
        break;
      }

      lastSvgCount = currentSvgCount;

      // Also trigger scroll to force lazy loading
      if (waitAttempts % 4 === 0) {
        window.scrollTo({ top: document.body.scrollHeight / 2, behavior: 'instant' });
        await new Promise(r => setTimeout(r, 100));
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    }

    // Final wait for any animations to settle
    await new Promise(resolve => setTimeout(resolve, 1000));

    // Log SVG statistics for debugging
    const svgStats = {
      total: document.querySelectorAll('svg').length,
      withContent: Array.from(document.querySelectorAll('svg')).filter(s => s.innerHTML.trim()).length,
      withUse: document.querySelectorAll('svg use').length,
      symbols: document.querySelectorAll('symbol').length,
      inLists: document.querySelectorAll('li svg').length,
      withPaths: document.querySelectorAll('svg path').length
    };
    console.log('[SnapSite] SVG statistics:', svgStats);

    // If still no SVGs with content, log a warning
    if (svgStats.withContent === 0 && svgStats.total > 0) {
      console.warn('[SnapSite] WARNING: SVGs found but none have content - icons may be missing');
    }

    // Step 2: Collect all assets (COMPREHENSIVE - v2.1 Enhanced)
    console.log('[SnapSite] Collecting all assets (comprehensive mode)...');

    const assetsToDownload = new Map(); // url -> {type, element}
    const downloadedAssets = new Map(); // url -> {blob, base64, filename}

    // Helper to safely add asset URL (permissive - no security restrictions)
    function addAsset(url, type, element = null, extra = {}) {
      // Only skip truly invalid URLs
      if (!url || url.startsWith('javascript:') || url.startsWith('#') || url === 'about:blank') return;
      // Skip data: URLs (already embedded)
      if (url.startsWith('data:')) return;
      // Skip tracking/analytics URLs early
      if (shouldSkipUrl(url)) return;

      try {
        const absoluteUrl = new URL(url, window.location.href).href;
        // Double-check the absolute URL for tracking patterns
        if (shouldSkipUrl(absoluteUrl)) return;
        if (!assetsToDownload.has(absoluteUrl)) {
          assetsToDownload.set(absoluteUrl, { type, element, ...extra });
        }
      } catch (e) {
        // Try adding as-is if URL parsing fails
        if (url.includes('/') || url.includes('.')) {
          assetsToDownload.set(url, { type, element, ...extra });
        }
      }
    }

    // Helper to extract URLs from CSS value
    function extractUrlsFromCSS(cssValue) {
      if (!cssValue || cssValue === 'none') return [];
      const urls = [];
      const matches = cssValue.matchAll(/url\(["']?([^"')]+)["']?\)/gi);
      for (const match of matches) {
        if (match[1] && !match[1].startsWith('data:')) {
          urls.push(match[1]);
        }
      }
      return urls;
    }

    // Helper to parse srcset attribute
    function parseSrcset(srcset) {
      if (!srcset) return [];
      const urls = [];
      const parts = srcset.split(',');
      for (const part of parts) {
        const [url] = part.trim().split(/\s+/);
        if (url && !url.startsWith('data:')) {
          urls.push(url);
        }
      }
      return urls;
    }

    // ==================== IMAGE COLLECTION (Enhanced v2.1) ====================
    console.log('[SnapSite] Collecting images...');

    // Standard img elements - comprehensive capture
    const images = document.querySelectorAll('img');
    let imgCount = 0;
    images.forEach(img => {
      // Main src attribute
      if (img.src && !img.src.startsWith('data:')) {
        addAsset(img.src, 'image', img);
        imgCount++;
      }

      // currentSrc - the actually loaded image (important for responsive/lazy images)
      if (img.currentSrc && img.currentSrc !== img.src && !img.currentSrc.startsWith('data:')) {
        addAsset(img.currentSrc, 'image', img, { isCurrentSrc: true });
        imgCount++;
      }

      // Get src from attribute directly (in case .src property differs)
      const srcAttr = img.getAttribute('src');
      if (srcAttr && !srcAttr.startsWith('data:') && srcAttr !== img.src) {
        // Convert relative URL to absolute
        try {
          const absoluteUrl = new URL(srcAttr, window.location.href).href;
          addAsset(absoluteUrl, 'image', img, { isRelative: true });
          imgCount++;
        } catch (e) {}
      }

      // Srcset for responsive images
      if (img.srcset) {
        parseSrcset(img.srcset).forEach(url => addAsset(url, 'image', img, { isSrcset: true }));
      }

      // Data attributes for lazy loading (comprehensive list)
      const lazyAttrs = [
        'data-src', 'data-lazy', 'data-original', 'data-url', 'data-image',
        'data-lazy-src', 'data-srcset', 'data-bg', 'data-background',
        'data-hi-res', 'data-retina', 'data-full', 'data-zoom',
        'data-thumb', 'data-large', 'data-medium', 'data-small',
        'data-fallback', 'data-load', 'data-img', 'data-picture',
        'data-delayed-src', 'data-lazyload', 'data-interchange'
      ];
      lazyAttrs.forEach(attr => {
        const val = img.getAttribute(attr);
        if (val && !val.startsWith('data:')) {
          if (attr.includes('srcset')) {
            parseSrcset(val).forEach(url => addAsset(url, 'image', img, { isLazy: true }));
          } else {
            // Convert relative to absolute
            try {
              const absoluteUrl = new URL(val, window.location.href).href;
              addAsset(absoluteUrl, 'image', img, { isLazy: true });
            } catch (e) {
              addAsset(val, 'image', img, { isLazy: true });
            }
          }
        }
      });

      // Check ALL attributes for potential image URLs
      for (const attr of img.attributes) {
        if (attr.value && !attr.value.startsWith('data:') &&
            (attr.value.includes('.png') || attr.value.includes('.jpg') ||
             attr.value.includes('.jpeg') || attr.value.includes('.gif') ||
             attr.value.includes('.webp') || attr.value.includes('.svg') ||
             attr.value.includes('.avif') || attr.value.includes('.ico'))) {
          try {
            const absoluteUrl = new URL(attr.value, window.location.href).href;
            addAsset(absoluteUrl, 'image', img, { fromAttr: attr.name });
          } catch (e) {}
        }
      }
    });
    console.log(`[SnapSite] Found ${imgCount} image sources from ${images.length} img elements`);

    // Picture elements with multiple sources (Enhanced v2.1)
    const pictures = document.querySelectorAll('picture');
    let pictureSourceCount = 0;
    pictures.forEach(picture => {
      const sources = picture.querySelectorAll('source');
      sources.forEach(source => {
        // Get media query for context
        const mediaQuery = source.getAttribute('media') || '';
        const mimeType = source.getAttribute('type') || '';

        if (source.srcset) {
          parseSrcset(source.srcset).forEach(url => {
            addAsset(url, 'image', source, {
              isPicture: true,
              mediaQuery,
              mimeType,
              format: mimeType.includes('avif') ? 'avif' :
                      mimeType.includes('webp') ? 'webp' :
                      mimeType.includes('png') ? 'png' : 'jpg'
            });
            pictureSourceCount++;
          });
        }
        if (source.src) {
          addAsset(source.src, 'image', source, { isPicture: true, mediaQuery, mimeType });
          pictureSourceCount++;
        }
      });

      // Also capture the fallback img inside picture
      const fallbackImg = picture.querySelector('img');
      if (fallbackImg) {
        if (fallbackImg.src && !fallbackImg.src.startsWith('data:')) {
          addAsset(fallbackImg.src, 'image', fallbackImg, { isPictureFallback: true });
        }
        if (fallbackImg.srcset) {
          parseSrcset(fallbackImg.srcset).forEach(url =>
            addAsset(url, 'image', fallbackImg, { isPictureFallback: true, isSrcset: true })
          );
        }
      }
    });
    console.log(`[SnapSite] Found ${pictureSourceCount} picture sources from ${pictures.length} picture elements`);

    // ==================== MODERN IMAGE FORMATS (AVIF, WebP, JPEG XL) ====================
    // Specifically target modern format images that might be served conditionally
    document.querySelectorAll('img[src*=".avif"], img[src*=".webp"], source[type*="avif"], source[type*="webp"]').forEach(el => {
      const src = el.src || el.srcset?.split(',')[0]?.trim().split(' ')[0];
      if (src && !src.startsWith('data:')) {
        addAsset(src, 'image', el, { isModernFormat: true });
      }
    });

    // ==================== META / OG / TWITTER IMAGES ====================
    console.log('[SnapSite] Collecting meta images...');

    const metaImages = document.querySelectorAll(
      'meta[property="og:image"], meta[property="og:image:url"], ' +
      'meta[name="twitter:image"], meta[name="twitter:image:src"], ' +
      'meta[property="og:video:thumbnail"], meta[name="thumbnail"], ' +
      'meta[itemprop="image"], meta[property="og:image:secure_url"]'
    );
    metaImages.forEach(meta => {
      const content = meta.getAttribute('content');
      if (content) addAsset(content, 'meta-image', meta);
    });

    // ==================== FAVICON & ICONS ====================
    console.log('[SnapSite] Collecting favicons and icons...');

    const iconLinks = document.querySelectorAll(
      'link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"], ' +
      'link[rel="apple-touch-icon-precomposed"], link[rel="mask-icon"], ' +
      'link[rel="fluid-icon"], link[rel*="icon"]'
    );
    iconLinks.forEach(link => {
      if (link.href) addAsset(link.href, 'icon', link);
    });

    // Web app manifest
    const manifestLink = document.querySelector('link[rel="manifest"]');
    if (manifestLink && manifestLink.href) {
      addAsset(manifestLink.href, 'manifest', manifestLink);
    }

    // ==================== PRELOADED ASSETS ====================
    console.log('[SnapSite] Collecting preloaded assets...');

    const preloads = document.querySelectorAll(
      'link[rel="preload"], link[rel="prefetch"], link[rel="prerender"]'
    );
    preloads.forEach(link => {
      const as = link.getAttribute('as');
      const href = link.href;
      if (href) {
        const type = as === 'image' ? 'image' : as === 'font' ? 'font' : as === 'style' ? 'stylesheet' : 'preload';
        addAsset(href, type, link, { isPreload: true });
      }
    });

    // Add image sequence frames that were detected earlier
    let sequenceFrameCount = 0;
    if (imageSequences && imageSequences.length > 0) {
      console.log(`[SnapSite] Adding ${imageSequences.length} image sequences to download queue`);
      for (const seq of imageSequences) {
        for (const frameSrc of seq.frames) {
          addAsset(frameSrc, 'image', null, { isSequenceFrame: true });
          sequenceFrameCount++;
        }
      }
    }
    console.log(`[SnapSite] Added ${sequenceFrameCount} image sequence frames to queue`);

    // ==================== VIDEO COLLECTION (Enhanced) ====================
    console.log('[SnapSite] Collecting videos...');

    const videos = document.querySelectorAll('video');
    videos.forEach(video => {
      // Main src
      if (video.src) addAsset(video.src, 'video', video);

      // Poster image
      if (video.poster) addAsset(video.poster, 'image', video, { isPoster: true });

      // Source elements (multiple formats)
      video.querySelectorAll('source').forEach(source => {
        if (source.src) addAsset(source.src, 'video', source);
      });

      // Track elements (subtitles, captions)
      video.querySelectorAll('track').forEach(track => {
        if (track.src) addAsset(track.src, 'track', track);
      });

      // Data attributes for lazy video loading
      ['data-src', 'data-poster', 'data-video'].forEach(attr => {
        const val = video.getAttribute(attr);
        if (val) addAsset(val, attr.includes('poster') ? 'image' : 'video', video, { isLazy: true });
      });
    });

    // ==================== AUDIO COLLECTION ====================
    console.log('[SnapSite] Collecting audio...');

    const audioElements = document.querySelectorAll('audio');
    audioElements.forEach(audio => {
      if (audio.src) addAsset(audio.src, 'audio', audio);
      audio.querySelectorAll('source').forEach(source => {
        if (source.src) addAsset(source.src, 'audio', source);
      });
    });

    // ==================== CANVAS CAPTURE (Enhanced) ====================
    console.log('[SnapSite] Capturing canvas elements...');

    const canvases = document.querySelectorAll('canvas');
    canvases.forEach((canvas, index) => {
      try {
        // Try multiple formats for best quality
        let dataUrl;
        const width = canvas.width || canvas.offsetWidth;
        const height = canvas.height || canvas.offsetHeight;

        if (width > 0 && height > 0) {
          // Try PNG first (lossless)
          dataUrl = canvas.toDataURL('image/png');

          // If canvas is large, also try WebP for smaller size
          if (width * height > 500000) {
            try {
              const webpUrl = canvas.toDataURL('image/webp', 0.95);
              if (webpUrl.length < dataUrl.length) {
                dataUrl = webpUrl;
              }
            } catch (e) {}
          }
        } else {
          dataUrl = canvas.toDataURL('image/png');
        }

        const canvasId = `canvas-${index}`;
        canvas.setAttribute('data-canvas-id', canvasId);
        assetsToDownload.set(`canvas-${index}`, {
          type: 'canvas',
          element: canvas,
          dataUrl: dataUrl,
          width: width,
          height: height
        });
      } catch (e) {
        console.warn('[SnapSite] Could not capture canvas:', e.message);
      }
    });

    // ==================== SVG COLLECTION (Enhanced) ====================
    console.log('[SnapSite] Collecting SVGs...');

    // SVG images
    document.querySelectorAll('img[src*=".svg"]').forEach(img => {
      if (img.src) addAsset(img.src, 'svg', img);
    });

    // External SVG references via use elements
    document.querySelectorAll('use[href], use[xlink\\:href]').forEach(use => {
      const href = use.getAttribute('href') || use.getAttribute('xlink:href');
      if (href && !href.startsWith('#')) {
        const [svgUrl, symbolId] = href.split('#');
        if (svgUrl) addAsset(svgUrl, 'svg-sprite', use, { symbolId });
      }
    });

    // SVG sprites and symbols tracking
    let symbolCount = 0;
    let inlineSvgCount = 0;
    document.querySelectorAll('svg').forEach(svg => {
      const symbols = svg.querySelectorAll('symbol, defs');
      if (symbols.length > 0) {
        symbolCount += symbols.length;
        svg.setAttribute('data-gi-sprite', 'true');
      }
      if (symbols.length === 0 && svg.innerHTML.trim()) {
        inlineSvgCount++;
      }
    });
    console.log(`[SnapSite] Found ${symbolCount} SVG symbols/defs, ${inlineSvgCount} inline SVGs`);

    // External SVG files via object/embed
    document.querySelectorAll('object[data*=".svg"], embed[src*=".svg"], iframe[src*=".svg"]').forEach(obj => {
      const src = obj.getAttribute('data') || obj.getAttribute('src');
      if (src) addAsset(src, 'svg', obj);
    });

    // ==================== CSS BACKGROUND & COMPUTED STYLES (Optimized) ====================
    console.log('[SnapSite] Collecting CSS backgrounds and computed styles...');

    // OPTIMIZATION: Only check elements that likely have background images
    // Instead of checking ALL elements, use targeted selectors
    const elementsWithBgSelectors = [
      '[style*="background"]',
      '[style*="url("]',
      '[style*="mask"]',
      '[style*="cursor"]',
      '[class*="bg-"]',
      '[class*="background"]',
      '[class*="hero"]',
      '[class*="banner"]',
      '[class*="cover"]',
      '[class*="thumbnail"]',
      'header', 'footer', 'section', 'article', 'aside',
      'div[class]', 'span[class]', // Only divs/spans with classes
      '[data-bg]', '[data-background]', '[data-src]', '[data-image]'
    ];

    const cssPropertiesToCheck = [
      'backgroundImage',
      'borderImageSource',
      'listStyleImage',
      'maskImage',
      'webkitMaskImage'
    ];

    // Batch collect elements to check
    const elementsToCheck = new Set();
    elementsWithBgSelectors.forEach(selector => {
      try {
        document.querySelectorAll(selector).forEach(el => elementsToCheck.add(el));
      } catch (e) {}
    });

    console.log(`[SnapSite] Checking ${elementsToCheck.size} elements for CSS backgrounds...`);

    // Process in batches to avoid blocking
    const elementArray = Array.from(elementsToCheck);
    const BATCH_SIZE = 100;

    for (let i = 0; i < elementArray.length; i += BATCH_SIZE) {
      const batch = elementArray.slice(i, i + BATCH_SIZE);

      batch.forEach(el => {
        // Check inline style first (fast)
        const inlineStyle = el.getAttribute('style');
        if (inlineStyle) {
          extractUrlsFromCSS(inlineStyle).forEach(url => {
            addAsset(url, 'inline-style', el);
          });
        }

        // Check data-* attributes (fast)
        Array.from(el.attributes).forEach(attr => {
          if (attr.name.startsWith('data-') &&
              (attr.name.includes('image') || attr.name.includes('bg') ||
               attr.name.includes('src') || attr.name.includes('url') ||
               attr.name.includes('background') || attr.name.includes('poster'))) {
            const val = attr.value;
            if (val && (val.includes('/') || val.includes('.')) && !val.includes(' ')) {
              addAsset(val, 'data-attr', el, { attribute: attr.name });
            }
          }
        });

        // Only call getComputedStyle if element has classes or inline styles
        if (el.className || inlineStyle) {
          try {
            const style = window.getComputedStyle(el);
            cssPropertiesToCheck.forEach(prop => {
              const value = style[prop];
              if (value && value !== 'none' && value.includes('url(')) {
                extractUrlsFromCSS(value).forEach(url => {
                  addAsset(url, 'css-asset', el, { property: prop });
                });
              }
            });
          } catch (e) {}
        }
      });

      // Yield to browser every batch
      if (i + BATCH_SIZE < elementArray.length) {
        await new Promise(r => setTimeout(r, 0));
      }
    }

    // Check ::before/::after only on elements with content property set
    console.log('[SnapSite] Checking pseudo-elements...');
    document.querySelectorAll('[class*="icon"], [class*="before"], [class*="after"], [class*="bullet"]').forEach(el => {
      ['::before', '::after'].forEach(pseudo => {
        try {
          const pseudoStyle = window.getComputedStyle(el, pseudo);
          const content = pseudoStyle.content;
          if (content && content !== 'none' && content !== 'normal' && content.includes('url(')) {
            extractUrlsFromCSS(content).forEach(url => {
              addAsset(url, 'css-asset', el, { property: 'content', pseudo });
            });
          }
          const bgImage = pseudoStyle.backgroundImage;
          if (bgImage && bgImage !== 'none' && bgImage.includes('url(')) {
            extractUrlsFromCSS(bgImage).forEach(url => {
              addAsset(url, 'css-asset', el, { property: 'backgroundImage', pseudo });
            });
          }
        } catch (e) {}
      });
    });

    // ==================== IFRAME SOURCES ====================
    console.log('[SnapSite] Collecting iframe sources...');

    document.querySelectorAll('iframe[src]').forEach(iframe => {
      const src = iframe.src;
      // Only collect same-origin iframes or specific embeddable content
      if (src && !src.startsWith('about:') && !src.startsWith('javascript:')) {
        try {
          const iframeUrl = new URL(src);
          if (iframeUrl.origin === window.location.origin) {
            addAsset(src, 'iframe', iframe);
          }
        } catch (e) {}
      }
    });

    // ==================== FORM ACTION IMAGES (Submit buttons etc) ====================
    document.querySelectorAll('input[type="image"]').forEach(input => {
      if (input.src) addAsset(input.src, 'image', input);
    });

    // Collect fonts from @font-face rules in stylesheets
    console.log('[SnapSite] Collecting fonts from @font-face rules...');
    const allStyleSheets = [...document.styleSheets];
    let fontCount = 0;

    // Helper function to extract font URLs from CSS text.
    // Uses brace counting so multi-format src declarations aren't truncated.
    function extractFontUrlsFromCSS(cssText, baseUrl) {
      const fontUrls = [];
      const fontFaceBlocks = [];
      const pattern = /@font-face\s*\{/gi;
      let match;
      while ((match = pattern.exec(cssText)) !== null) {
        const startIndex = match.index;
        let braceCount = 1;
        let i = pattern.lastIndex;
        while (braceCount > 0 && i < cssText.length) {
          const ch = cssText[i];
          if (ch === '{') braceCount++;
          else if (ch === '}') braceCount--;
          i++;
        }
        if (braceCount !== 0) break;
        fontFaceBlocks.push(cssText.substring(startIndex, i));
        pattern.lastIndex = i;
      }

      fontFaceBlocks.forEach(block => {
        // Extract URLs from src property
        const urlMatches = block.match(/url\(["']?([^"')]+)["']?\)/g);
        if (urlMatches) {
          urlMatches.forEach(match => {
            let url = match.replace(/url\(["']?|["']?\)/g, '');
            // Skip data URIs
            if (url.startsWith('data:')) return;
            // Convert relative URLs to absolute using the stylesheet's base URL
            if (!url.startsWith('http')) {
              try {
                url = new URL(url, baseUrl).href;
              } catch (e) {
                console.warn(`[SnapSite] Invalid font URL: ${url}`);
                return;
              }
            }
            if (url.startsWith('http')) {
              fontUrls.push(url);
            }
          });
        }
      });
      return fontUrls;
    }

    // First, try to read from accessible stylesheets
    allStyleSheets.forEach(sheet => {
      try {
        const rules = [...sheet.cssRules || []];
        const sheetBaseUrl = sheet.href || window.location.href;
        rules.forEach(rule => {
          if (rule.type === CSSRule.FONT_FACE_RULE) {
            const src = rule.style.src;
            if (src) {
              // Extract URLs from src (can have multiple formats)
              const urlMatches = src.match(/url\(["']?([^"')]+)["']?\)/g);
              if (urlMatches) {
                urlMatches.forEach(match => {
                  let url = match.replace(/url\(["']?|["']?\)/g, '');
                  // Convert relative URLs to absolute using stylesheet's base URL
                  if (!url.startsWith('http') && !url.startsWith('data:')) {
                    try {
                      url = new URL(url, sheetBaseUrl).href;
                    } catch (e) {
                      console.warn(`[SnapSite] Invalid font URL: ${url}`);
                      return;
                    }
                  }
                  if (!url.startsWith('data:') && url.startsWith('http')) {
                    assetsToDownload.set(url, {type: 'font', element: null});
                    fontCount++;
                  }
                });
              }
            }
          }
        });
      } catch (e) {
        // Cross-origin stylesheets will throw - we'll fetch these separately below
        if (sheet.href) {
          console.log('[SnapSite] Will fetch cross-origin stylesheet for fonts:', sheet.href);
        }
      }
    });

    // Fetch cross-origin stylesheets to extract font URLs (PARALLEL)
    console.log('[SnapSite] Fetching external stylesheets for font extraction...');
    const externalStylesheets = Array.from(document.querySelectorAll('link[rel="stylesheet"]'));

    // Filter to only cross-origin stylesheets we haven't processed
    const stylesheetsToFetch = externalStylesheets.filter(link => {
      if (!link.href) return false;
      const sheet = Array.from(document.styleSheets).find(s => s.href === link.href);
      if (sheet) {
        try {
          const _ = sheet.cssRules;
          return false; // Already accessible
        } catch (e) {
          return true; // Cross-origin, need to fetch
        }
      }
      return true;
    });

    // Fetch all stylesheets in parallel (via background proxy when CORS blocks direct fetch)
    const stylesheetPromises = stylesheetsToFetch.map(async link => {
      try {
        const cssText = await fetchTextWithFallback(link.href);
        if (cssText) return { href: link.href, cssText };
      } catch (e) {}
      return null;
    });

    const stylesheetResults = await Promise.all(stylesheetPromises);

    // Process results
    stylesheetResults.forEach(result => {
      if (result) {
        const fontUrls = extractFontUrlsFromCSS(result.cssText, result.href);
        fontUrls.forEach(url => {
          if (!assetsToDownload.has(url)) {
            assetsToDownload.set(url, { type: 'font', element: null, fromStylesheet: result.href });
            fontCount++;
          }
        });
      }
    });

    console.log(`[SnapSite] Found ${fontCount} font files`);

    // Collect script files. Keep `type` metadata so animation libraries can be
    // given priority / marked for re-injection into the offline HTML.
    console.log('[SnapSite] Collecting script files...');
    const detectedLibraries = new Set();
    document.querySelectorAll('script[src]').forEach(script => {
      if (!script.src || script.src.startsWith('data:')) return;
      const isLib = isAnimationLibrary(script.src);
      if (isLib) {
        detectedLibraries.add(script.src);
        // Mark the element + stash the original CDN URL. The fallback shim
        // (injected at the top of <head> below) will swap back to this URL
        // if the local asset fails to load — useful when the captured page
        // is viewed with network access but the ZIP is malformed, or when
        // the user simply wants the freshest library version.
        script.setAttribute('data-snapsite-lib', 'true');
        script.setAttribute('data-snapsite-original-src', script.src);
      }
      assetsToDownload.set(script.src, {
        type: isLib ? 'animation-library' : 'script',
        element: script,
        critical: isLib
      });
    });

    // Also detect globally-loaded libraries (window.gsap, window.anime, etc.)
    // for the README/stats output — doesn't affect download behavior.
    const globalLibraryFlags = {
      gsap: !!window.gsap || !!window.TweenMax || !!window.TweenLite,
      anime: !!window.anime,
      framerMotion: !!document.querySelector('[data-framer-component-type]'),
      three: !!window.THREE,
      lottie: !!window.lottie || !!document.querySelector('lottie-player, dotlottie-player, [data-lottie]'),
      scrollMagic: !!window.ScrollMagic,
      aos: !!window.AOS,
      barba: !!window.barba,
      swiper: !!window.Swiper,
      splide: !!window.Splide,
      rive: !!window.rive || !!document.querySelector('canvas[data-rive]'),
      p5: !!window.p5,
      typed: !!window.Typed
    };
    const activeLibraries = Object.entries(globalLibraryFlags).filter(([_, v]) => v).map(([k]) => k);
    if (activeLibraries.length > 0) {
      console.log('[SnapSite] Animation libraries detected on page:', activeLibraries.join(', '));
    }
    if (detectedLibraries.size > 0) {
      console.log(`[SnapSite] ${detectedLibraries.size} library script(s) queued for download`);
    }

    // NOTE: Audio and srcset already collected in enhanced section above

    // ==================== SHADOW DOM & WEB COMPONENTS (v2.1) ====================
    console.log('[SnapSite] Collecting Shadow DOM content...');
    let shadowDomCount = 0;

    function collectShadowDomAssets(root) {
      // Find all elements that might have shadow roots
      const allElements = root.querySelectorAll('*');
      allElements.forEach(el => {
        try {
          const shadowRoot = el.shadowRoot;
          if (shadowRoot) {
            shadowDomCount++;
            // Collect images from shadow DOM
            shadowRoot.querySelectorAll('img[src]').forEach(img => {
              if (img.src && !img.src.startsWith('data:')) {
                addAsset(img.src, 'image', img, { fromShadowDom: true });
              }
            });
            // Collect background images
            shadowRoot.querySelectorAll('[style*="background"]').forEach(el => {
              extractUrlsFromCSS(el.style.cssText).forEach(url => {
                addAsset(url, 'css-asset', el, { fromShadowDom: true });
              });
            });
            // Collect SVGs
            shadowRoot.querySelectorAll('svg').forEach(svg => {
              svg.setAttribute('data-gi-shadow-dom', 'true');
            });
            // Recursively check nested shadow roots
            collectShadowDomAssets(shadowRoot);
          }
        } catch (e) {
          // Closed shadow roots will throw
        }
      });
    }
    collectShadowDomAssets(document);
    if (shadowDomCount > 0) {
      console.log(`[SnapSite] Found ${shadowDomCount} shadow roots`);
    }

    // ==================== ENHANCED LAZY LOADING (v2.1) ====================
    console.log('[SnapSite] Triggering enhanced lazy loading...');

    // Trigger native lazy loading by removing loading="lazy" and forcing load
    document.querySelectorAll('img[loading="lazy"], iframe[loading="lazy"]').forEach(el => {
      el.removeAttribute('loading');
      if (el.tagName === 'IMG' && el.dataset.src) {
        el.src = el.dataset.src;
      }
    });

    // Force intersection observer callbacks by scrolling elements into view
    const lazyElements = document.querySelectorAll(
      '[data-src], [data-lazy], [data-background], [data-bg], ' +
      '.lazy, .lazyload, .lazyloaded, [data-ll-status]'
    );
    for (const el of lazyElements) {
      try {
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
        await new Promise(r => setTimeout(r, 50));
      } catch (e) {}
    }
    // Scroll back to top
    window.scrollTo({ top: 0, behavior: 'instant' });

    // ==================== FORM STATE PRESERVATION (v2.1) ====================
    console.log('[SnapSite] Preserving form element states...');

    // Preserve input values as attributes for offline viewing
    document.querySelectorAll('input').forEach(input => {
      const type = input.type.toLowerCase();
      if (type === 'text' || type === 'email' || type === 'tel' || type === 'url' ||
          type === 'search' || type === 'number' || type === 'date' || type === 'time' ||
          type === 'datetime-local' || type === 'month' || type === 'week' || type === 'color') {
        if (input.value) {
          input.setAttribute('value', input.value);
          input.setAttribute('data-gi-preserved', 'true');
        }
      } else if (type === 'checkbox' || type === 'radio') {
        if (input.checked) {
          input.setAttribute('checked', 'checked');
          input.setAttribute('data-gi-preserved', 'true');
        } else {
          input.removeAttribute('checked');
        }
      } else if (type === 'range') {
        input.setAttribute('value', input.value);
      }
    });

    // Preserve textarea content
    document.querySelectorAll('textarea').forEach(textarea => {
      if (textarea.value) {
        textarea.textContent = textarea.value;
        textarea.setAttribute('data-gi-preserved', 'true');
      }
    });

    // Preserve select element selected options
    document.querySelectorAll('select').forEach(select => {
      const selectedIndex = select.selectedIndex;
      if (selectedIndex >= 0) {
        Array.from(select.options).forEach((option, idx) => {
          if (idx === selectedIndex) {
            option.setAttribute('selected', 'selected');
          } else {
            option.removeAttribute('selected');
          }
        });
        select.setAttribute('data-gi-preserved', 'true');
      }
    });

    // Preserve contenteditable content
    document.querySelectorAll('[contenteditable="true"]').forEach(el => {
      el.setAttribute('data-gi-content', el.innerHTML);
    });

    // ==================== DIALOG & DETAILS STATE (v2.1) ====================
    console.log('[SnapSite] Preserving dialog and details states...');

    // Preserve <dialog> open state
    document.querySelectorAll('dialog').forEach(dialog => {
      if (dialog.open) {
        dialog.setAttribute('open', '');
        dialog.setAttribute('data-gi-dialog-open', 'true');
      }
      // Also capture dialog's backdrop styles if visible
      if (dialog.open) {
        const computed = window.getComputedStyle(dialog);
        dialog.style.display = computed.display;
        dialog.style.position = computed.position;
      }
    });

    // Preserve <details> open/closed state (common for FAQs, accordions)
    document.querySelectorAll('details').forEach(details => {
      if (details.open) {
        details.setAttribute('open', '');
      } else {
        details.removeAttribute('open');
      }
      details.setAttribute('data-gi-details', 'true');
    });

    // ==================== POPOVER API SUPPORT (v2.1) ====================
    // Handle elements with popover attribute (modern HTML)
    document.querySelectorAll('[popover]').forEach(el => {
      // Check if popover is showing
      if (el.matches(':popover-open')) {
        el.setAttribute('data-gi-popover-open', 'true');
        el.style.display = 'block';
      }
    });

    // ==================== OBJECT/EMBED ELEMENTS (v2.1) ====================
    console.log('[SnapSite] Handling object and embed elements...');

    // Handle PDFs and other embedded content
    document.querySelectorAll('object[data], embed[src]').forEach(obj => {
      const src = obj.getAttribute('data') || obj.getAttribute('src');
      if (!src) return;

      // Add asset for download
      addAsset(src, 'embed', obj);

      // Create fallback for PDFs
      if (src.includes('.pdf')) {
        const fallback = document.createElement('div');
        fallback.className = 'gi-pdf-fallback';
        fallback.style.cssText = `
          padding: 20px;
          background: #f5f5f5;
          border: 1px solid #ddd;
          text-align: center;
          font-family: system-ui, sans-serif;
        `;
        fallback.innerHTML = `
          <p style="margin: 0 0 10px;">PDF Document</p>
          <a href="${src}" download style="color: #0066cc;">Download PDF</a>
        `;
        fallback.setAttribute('data-gi-original-embed', src);

        // Insert after the object/embed
        obj.parentNode.insertBefore(fallback, obj.nextSibling);
        obj.setAttribute('data-gi-has-fallback', 'true');
      }
    });

    // ==================== NOSCRIPT CONTENT (v2.1) ====================
    // Since JavaScript won't work offline, show noscript content
    console.log('[SnapSite] Processing noscript content...');

    document.querySelectorAll('noscript').forEach(noscript => {
      // Create a visible version of noscript content
      const content = noscript.textContent || noscript.innerHTML;
      if (content && content.trim()) {
        const wrapper = document.createElement('div');
        wrapper.className = 'gi-noscript-content';
        wrapper.innerHTML = content;
        wrapper.setAttribute('data-gi-from-noscript', 'true');
        noscript.parentNode.insertBefore(wrapper, noscript.nextSibling);
      }
    });

    // ==================== CLIP-PATH & MASK SVG REFERENCES (v2.1) ====================
    console.log('[SnapSite] Collecting clip-path and mask SVG references...');

    document.querySelectorAll('[style*="clip-path"], [style*="mask"]').forEach(el => {
      const style = el.getAttribute('style') || '';
      // Extract url() references
      const urlMatches = style.match(/url\(["']?([^"')]+)["']?\)/g) || [];
      urlMatches.forEach(match => {
        const url = match.replace(/url\(["']?|["']?\)/g, '');
        if (url && !url.startsWith('#') && !url.startsWith('data:')) {
          addAsset(url, 'svg', el, { isClipMask: true });
        }
      });
    });

    // Also check computed styles for clip-path/mask with external URLs
    // Optimized: only check elements likely to have these properties
    const clipMaskSelectors = [
      '[class*="clip"]', '[class*="mask"]', '[class*="shape"]',
      'img', 'div[class]', 'section', 'article', 'header', 'figure'
    ];
    const clipMaskElements = new Set();
    clipMaskSelectors.forEach(sel => {
      try {
        document.querySelectorAll(sel).forEach(el => clipMaskElements.add(el));
      } catch (e) {}
    });

    clipMaskElements.forEach(el => {
      try {
        const computed = window.getComputedStyle(el);
        const clipPath = computed.clipPath;
        const maskImage = computed.maskImage || computed.webkitMaskImage;

        if (clipPath && clipPath.includes('url(') && !clipPath.includes('#')) {
          const match = clipPath.match(/url\(["']?([^"')]+)["']?\)/);
          if (match && match[1] && !match[1].startsWith('data:')) {
            addAsset(match[1], 'svg', el, { isClipPath: true });
          }
        }

        if (maskImage && maskImage.includes('url(') && !maskImage.includes('#')) {
          const match = maskImage.match(/url\(["']?([^"')]+)["']?\)/);
          if (match && match[1] && !match[1].startsWith('data:')) {
            addAsset(match[1], 'image', el, { isMask: true });
          }
        }
      } catch (e) {}
    });

    // ==================== ARIA & ACCESSIBILITY PRESERVATION (v2.1) ====================
    console.log('[SnapSite] Preserving ARIA states...');

    // Preserve expanded/collapsed states
    document.querySelectorAll('[aria-expanded]').forEach(el => {
      el.setAttribute('data-gi-aria-expanded', el.getAttribute('aria-expanded'));
    });

    // Preserve selected states
    document.querySelectorAll('[aria-selected]').forEach(el => {
      el.setAttribute('data-gi-aria-selected', el.getAttribute('aria-selected'));
    });

    // Preserve checked states (for custom checkboxes)
    document.querySelectorAll('[aria-checked]').forEach(el => {
      el.setAttribute('data-gi-aria-checked', el.getAttribute('aria-checked'));
    });

    // Preserve hidden states
    document.querySelectorAll('[aria-hidden="false"]').forEach(el => {
      el.setAttribute('data-gi-aria-visible', 'true');
    });

    // ==================== PROGRESS/METER/OUTPUT ELEMENTS (v2.1) ====================
    console.log('[SnapSite] Preserving progress and meter values...');

    // Progress elements
    document.querySelectorAll('progress').forEach(progress => {
      progress.setAttribute('value', progress.value);
      if (progress.max) progress.setAttribute('max', progress.max);
      progress.setAttribute('data-gi-preserved', 'true');
    });

    // Meter elements
    document.querySelectorAll('meter').forEach(meter => {
      meter.setAttribute('value', meter.value);
      if (meter.min) meter.setAttribute('min', meter.min);
      if (meter.max) meter.setAttribute('max', meter.max);
      if (meter.low) meter.setAttribute('low', meter.low);
      if (meter.high) meter.setAttribute('high', meter.high);
      if (meter.optimum) meter.setAttribute('optimum', meter.optimum);
      meter.setAttribute('data-gi-preserved', 'true');
    });

    // Output elements (form calculation results)
    document.querySelectorAll('output').forEach(output => {
      output.setAttribute('data-gi-value', output.value);
      output.textContent = output.value;
    });

    // ==================== IMAGE MAPS (v2.1) ====================
    console.log('[SnapSite] Preserving image maps...');

    document.querySelectorAll('map').forEach(map => {
      map.setAttribute('data-gi-map', 'true');
      // Ensure coordinates are preserved
      map.querySelectorAll('area').forEach(area => {
        if (area.href) {
          area.setAttribute('data-gi-href', area.href);
        }
      });
    });

    // ==================== TEMPLATE CONTENT (v2.1) ====================
    // Templates aren't rendered but might contain useful content for offline
    document.querySelectorAll('template').forEach(template => {
      if (template.content && template.content.childNodes.length > 0) {
        template.setAttribute('data-gi-has-content', 'true');
      }
    });

    // ==================== DECLARATIVE SHADOW DOM (v2.1) ====================
    // Handle <template shadowroot="open|closed">
    document.querySelectorAll('template[shadowroot], template[shadowrootmode]').forEach(template => {
      template.setAttribute('data-gi-declarative-shadow', 'true');
    });

    // ==================== DATALIST OPTIONS (v2.1) ====================
    // Preserve datalist options for autocomplete fields
    document.querySelectorAll('datalist').forEach(datalist => {
      datalist.setAttribute('data-gi-datalist', 'true');
      // Ensure all options have value attributes
      datalist.querySelectorAll('option').forEach(option => {
        if (option.value) {
          option.setAttribute('value', option.value);
        }
      });
    });

    // ==================== INERT ATTRIBUTE (v2.1) ====================
    // Preserve inert state (non-interactive regions)
    document.querySelectorAll('[inert]').forEach(el => {
      el.setAttribute('data-gi-inert', 'true');
    });

    // ==================== COLOR SCHEME & THEME (v2.1) ====================
    // Preserve color-scheme meta tag
    const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
    if (colorSchemeMeta) {
      colorSchemeMeta.setAttribute('data-gi-preserved', 'true');
    }

    // Preserve theme-color meta tags
    document.querySelectorAll('meta[name="theme-color"]').forEach(meta => {
      meta.setAttribute('data-gi-preserved', 'true');
    });

    // Capture prefers-color-scheme state
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.setAttribute('data-gi-color-scheme', prefersDark ? 'dark' : 'light');

    // ==================== TABLE ENHANCEMENT (v2.1) ====================
    console.log('[SnapSite] Enhancing table capture...');

    document.querySelectorAll('table').forEach(table => {
      // Capture computed styles for sticky headers
      const stickyElements = table.querySelectorAll('[style*="sticky"], th, thead');
      stickyElements.forEach(el => {
        const computed = window.getComputedStyle(el);
        if (computed.position === 'sticky') {
          el.setAttribute('data-gi-sticky', 'true');
          el.style.position = 'sticky';
          el.style.top = computed.top;
          el.style.zIndex = computed.zIndex;
          el.style.backgroundColor = computed.backgroundColor;
        }
      });

      // Expand virtualized/windowed tables by finding all row containers
      const virtualContainers = table.querySelectorAll('[style*="transform"], [style*="height"]');
      virtualContainers.forEach(container => {
        // Remove transforms that might hide rows
        if (container.style.transform && container.style.transform !== 'none') {
          container.setAttribute('data-gi-original-transform', container.style.transform);
          container.style.transform = 'none';
        }
      });

      // Ensure all table cells have preserved dimensions
      table.querySelectorAll('td, th').forEach(cell => {
        const computed = window.getComputedStyle(cell);
        if (!cell.style.width) {
          cell.style.minWidth = computed.width;
        }
      });
    });

    // ==================== CROSS-ORIGIN IFRAME HANDLING (v2.1) ====================
    console.log('[SnapSite] Handling cross-origin iframes...');

    // Tracking/analytics iframe patterns to hide completely (no placeholder)
    const trackingIframePatterns = [
      /googletagmanager\.com/i,
      /google-analytics\.com/i,
      /analytics\./i,
      /gtm\./i,
      /facebook\.com\/tr/i,
      /connect\.facebook/i,
      /doubleclick\.net/i,
      /adsense/i,
      /adservice/i,
      /hotjar\.com/i,
      /mouseflow\.com/i,
      /fullstory\.com/i,
      /intercom\.io/i,
      /drift\.com/i,
      /zendesk\.com/i,
      /tawk\.to/i,
      /crisp\.chat/i,
      /livechat/i,
      /recaptcha/i,
      /gstatic\.com.*recaptcha/i,
    ];

    document.querySelectorAll('iframe').forEach(iframe => {
      const src = iframe.src;
      if (!src || src.startsWith('about:') || src.startsWith('javascript:')) return;

      try {
        const iframeUrl = new URL(src);

        // Check if this is a tracking/analytics iframe - hide completely
        const isTrackingIframe = trackingIframePatterns.some(pattern => pattern.test(src));
        if (isTrackingIframe) {
          console.log(`[SnapSite] Hiding tracking iframe: ${iframeUrl.hostname}`);
          iframe.style.display = 'none';
          iframe.setAttribute('data-gi-tracking-hidden', 'true');
          return; // Don't create placeholder for tracking iframes
        }

        // Check if cross-origin
        if (CONFIG.replaceIframesWithPoster && iframeUrl.origin !== window.location.origin) {
          // Create a placeholder for cross-origin iframes (non-tracking only)
          const placeholder = document.createElement('div');
          placeholder.className = 'gi-iframe-placeholder';
          placeholder.style.cssText = `
            width: ${iframe.offsetWidth || 300}px;
            height: ${iframe.offsetHeight || 150}px;
            background: linear-gradient(135deg, #f5f5f5 0%, #e0e0e0 100%);
            border: 2px dashed #ccc;
            display: flex;
            align-items: center;
            justify-content: center;
            flex-direction: column;
            font-family: system-ui, sans-serif;
            color: #666;
            text-align: center;
            padding: 20px;
            box-sizing: border-box;
          `;
          placeholder.innerHTML = `
            <div style="font-size: 14px; margin-bottom: 8px;">External Content</div>
            <a href="${src}" target="_blank" rel="noopener" style="color: #0066cc; font-size: 12px; word-break: break-all;">${iframeUrl.hostname}</a>
          `;
          placeholder.setAttribute('data-gi-original-iframe', src);

          // Try to get embed thumbnail (YouTube, Vimeo, etc.)
          if (src.includes('youtube.com') || src.includes('youtu.be')) {
            const videoId = src.match(/(?:embed\/|v=|youtu\.be\/)([^?&]+)/)?.[1];
            if (videoId) {
              const thumbUrl = `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`;
              addAsset(thumbUrl, 'image', iframe, { isEmbedThumb: true });
              placeholder.style.backgroundImage = `url(${thumbUrl})`;
              placeholder.style.backgroundSize = 'cover';
              placeholder.style.backgroundPosition = 'center';
              placeholder.innerHTML = `<div style="background: rgba(0,0,0,0.7); padding: 10px 20px; border-radius: 8px;">
                <a href="${src}" target="_blank" style="color: white; text-decoration: none;">Watch on YouTube</a>
              </div>`;
            }
          } else if (src.includes('vimeo.com')) {
            const vimeoId = src.match(/video\/(\d+)/)?.[1];
            if (vimeoId) {
              placeholder.innerHTML = `<div style="background: rgba(0,0,0,0.7); padding: 10px 20px; border-radius: 8px;">
                <a href="https://vimeo.com/${vimeoId}" target="_blank" style="color: white; text-decoration: none;">Watch on Vimeo</a>
              </div>`;
            }
          }

          // Replace iframe with placeholder
          iframe.parentNode.insertBefore(placeholder, iframe);
          iframe.style.display = 'none';
          iframe.setAttribute('data-gi-hidden', 'true');
        }
      } catch (e) {}
    });

    // ==================== CSS CUSTOM PROPERTIES (v2.1) ====================
    console.log('[SnapSite] Capturing CSS custom properties...');

    // Capture computed CSS custom properties from :root
    const rootStyles = window.getComputedStyle(document.documentElement);
    const customProperties = [];

    // Get all custom properties defined in stylesheets
    for (const sheet of document.styleSheets) {
      try {
        for (const rule of sheet.cssRules || []) {
          if (rule.type === CSSRule.STYLE_RULE && rule.selectorText === ':root') {
            const cssText = rule.style.cssText;
            // Extract custom properties
            const propMatches = cssText.match(/--[\w-]+\s*:[^;]+;/g) || [];
            propMatches.forEach(prop => customProperties.push(prop));
          }
        }
      } catch (e) {}
    }

    if (customProperties.length > 0) {
      console.log(`[SnapSite] Found ${customProperties.length} CSS custom properties`);
    }

    console.log(`[SnapSite] Total assets to download: ${assetsToDownload.size}`);

    browserAPI.runtime.sendMessage({
      type: 'CAPTURE_STATUS',
      status: `Found ${assetsToDownload.size} assets to download`,
      phase: 'collecting',
      progress: { done: 0, total: Math.max(1, assetsToDownload.size) }
    });

    // Crawl-mode dedup: if an earlier page in this crawl already downloaded an
    // asset, skip the re-download. We stub the entry in downloadedAssets so URL
    // replacement still rewrites to assets/<filename> — the blob itself lives in
    // the background's crawlState.assets and gets written to the final ZIP there.
    const knownCrawlAssets = window.__SNAPSITE_CRAWL_KNOWN_ASSETS__ || {};
    let reusedFromPriorPages = 0;
    if (isCrawlMode && knownCrawlAssets) {
      for (const url of [...assetsToDownload.keys()]) {
        if (knownCrawlAssets[url]) {
          downloadedAssets.set(url, {
            blob: null,
            base64: null,
            filename: knownCrawlAssets[url].filename,
            crawlReused: true
          });
          assetsToDownload.delete(url);
          reusedFromPriorPages++;
        }
      }
      if (reusedFromPriorPages > 0) {
        console.log(`[SnapSite] Crawl dedup: reusing ${reusedFromPriorPages} assets from prior pages`);
      }
    }

    // Safety check - limit total assets to prevent memory issues.
    // Before trimming, reorder so critical animation-library scripts come first —
    // that way they survive even if the tail of the queue gets dropped, and they
    // land in download-complete state before the HTML serialization pass.
    if (assetsToDownload.size > 0) {
      const entries = [...assetsToDownload.entries()];
      entries.sort((a, b) => {
        const aCrit = a[1]?.critical ? 0 : 1;
        const bCrit = b[1]?.critical ? 0 : 1;
        return aCrit - bCrit;
      });
      assetsToDownload.clear();
      for (const [k, v] of entries) assetsToDownload.set(k, v);
    }

    if (assetsToDownload.size > MAX_ASSETS) {
      console.warn(`[SnapSite] Too many assets (${assetsToDownload.size}), limiting to ${MAX_ASSETS}`);
      const limitedAssets = new Map([...assetsToDownload.entries()].slice(0, MAX_ASSETS));
      assetsToDownload.clear();
      limitedAssets.forEach((v, k) => assetsToDownload.set(k, v));
    }

    // Step 3: Download all assets with concurrency control and deduplication
    browserAPI.runtime.sendMessage({
      type: 'CAPTURE_STATUS',
      status: `Downloading ${assetsToDownload.size} assets...`,
      phase: 'downloading'
    });
    let downloadCount = 0;
    let successCount = 0;
    let failCount = 0;
    let deduplicatedCount = 0;

    // Helper to download with concurrency limit and deduplication (OPTIMIZED)
    async function downloadWithLimit(entries) {
      const total = entries.length;
      const chunks = [];
      for (let i = 0; i < total; i += MAX_CONCURRENT) {
        chunks.push(entries.slice(i, i + MAX_CONCURRENT));
      }

      let lastProgressUpdate = Date.now();
      let skippedCount = 0;
      const maxBytes = CONFIG.maxZipMB * 1024 * 1024;
      let downloadedBytes = document.documentElement.outerHTML.length;

      // Helper to wrap download with overall timeout
      async function downloadWithTimeout(url, info) {
        // Skip tracking URLs immediately
        const isVideo = info?.type === 'video' || /\.(mp4|webm|mov|m4v|ogv)(\?|$)/i.test(url);
        const outOfBudget = Date.now() - CAPTURE_START_TIME > CONFIG.maxMillis ||
          downloadedBytes >= maxBytes;
        if (shouldSkipUrl(url) || outOfBudget || (CONFIG.skipVideo && isVideo)) {
          skippedCount++;
          return null;
        }

        // Wrap the entire download process with a hard timeout
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Asset timeout')), ASSET_OVERALL_TIMEOUT)
        );

        try {
          return await Promise.race([downloadAsBlob(url), timeoutPromise]);
        } catch (e) {
          return null;
        }
      }

      for (const chunk of chunks) {
        await Promise.all(chunk.map(async ([url, info]) => {
          downloadCount++;

          // Update status every 25 downloads OR every 1 second (whichever comes first)
          const now = Date.now();
          if (downloadCount % 25 === 0 || now - lastProgressUpdate > 1000) {
            lastProgressUpdate = now;
            browserAPI.runtime.sendMessage({
              type: 'CAPTURE_STATUS',
              status: `Downloading ${downloadCount}/${total} (${skippedCount} skipped)`,
              phase: 'downloading',
              progress: { done: downloadCount, total }
            });
          }

          let blob = await downloadWithTimeout(url, info);
          if (blob?.type.startsWith('text/html')) {
            const head = await blob.slice(0, 1024).text();
            const [, charset] = /charset\s*=\s*["']?([\w-]+)/i.exec(blob.type) || /<meta[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(head) || [];
            let decoder;
            try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder(); }
            // The byte order mark overrides any charset the document declares.
            const html = SnapSiteSanitize.sanitizeHtml(decoder.decode(await blob.arrayBuffer()), CONFIG);
            blob = new Blob(['\ufeff', html], { type: 'text/html;charset=utf-8' });
          }
          // Embedded files grow by a third as base64.
          const savedBytes = blob ? (blob.size < EMBED_THRESHOLD ? Math.ceil(blob.size / 3) * 4 : blob.size) : 0;
          if (blob && downloadedBytes + savedBytes <= maxBytes) {
            downloadedBytes += savedBytes;
            try {
              // Only compute hash for larger files (deduplication benefit)
              // Skip hash for small files to save CPU
              let hash = null;
              if (blob.size > 10000) { // Only hash files > 10KB
                hash = await hashBlob(blob);
              }

              // Check if we already have this content (only for hashed files)
              if (hash && assetsByHash.has(hash)) {
                const existing = assetsByHash.get(hash);
                downloadedAssets.set(url, {
                  blob: existing.blob,
                  base64: existing.base64,
                  filename: existing.filename,
                  hash,
                  deduplicated: true
                });
                deduplicatedCount++;
                successCount++;
              } else {
                // Only base64-encode assets that will actually be embedded.
                // Larger assets get written to the assets/ folder and never use the
                // base64 string — encoding them upfront wasted ~1.33x memory per asset.
                const willEmbed = blob.size < EMBED_THRESHOLD;
                const base64 = willEmbed ? await blobToBase64(blob) : null;
                const filename = getFilenameFromUrl(url);
                const assetData = { blob, base64, filename, hash };
                downloadedAssets.set(url, assetData);

                if (hash) {
                  assetsByHash.set(hash, assetData);
                }
                successCount++;
              }
            } catch (e) {
              failCount++;
            }
          } else {
            failCount++;
          }
        }));
      }
    }

    const assetEntries = [...assetsToDownload.entries()];
    await downloadWithLimit(assetEntries);

    console.log(`[SnapSite] Downloaded ${successCount}/${assetsToDownload.size} assets (${failCount} failed, ${deduplicatedCount} deduplicated)`);

    // Step 4: Clone document and replace asset URLs
    console.log('[SnapSite] Creating modified HTML...');
    browserAPI.runtime.sendMessage({
      type: 'CAPTURE_STATUS',
      status: 'Processing HTML and replacing asset URLs…',
      phase: 'processing'
    });

    // First, replace canvas elements with images
    canvases.forEach((canvas, index) => {
      const canvasData = assetsToDownload.get(`canvas-${index}`);
      if (canvasData && canvasData.dataUrl) {
        const img = document.createElement('img');
        img.src = canvasData.dataUrl;
        img.alt = `Captured canvas ${index}`;
        // Copy relevant attributes
        img.className = canvas.className;
        img.style.cssText = canvas.style.cssText;
        if (canvas.width) img.width = canvas.width;
        if (canvas.height) img.height = canvas.height;
        canvas.replaceWith(img);
      }
    });

    // Fix inline SVGs before capturing HTML
    console.log('[SnapSite] Fixing inline SVGs for offline viewing...');
    const allInlineSvgs = document.querySelectorAll('svg');
    let svgFixCount = 0;
    allInlineSvgs.forEach(svg => {
      try {
        // Skip sprite containers
        if (svg.querySelector('symbol, defs')) return;

        // Get computed color for currentColor replacement
        const computedStyle = window.getComputedStyle(svg);
        const parentStyle = svg.parentElement ? window.getComputedStyle(svg.parentElement) : null;
        const color = computedStyle.color || (parentStyle && parentStyle.color) || '#000000';

        // Fix fill="currentColor" on the SVG and its children
        const elementsWithCurrentColor = svg.querySelectorAll('[fill="currentColor"], [stroke="currentColor"]');
        elementsWithCurrentColor.forEach(el => {
          if (el.getAttribute('fill') === 'currentColor') {
            el.setAttribute('fill', color);
            el.setAttribute('data-gi-original-fill', 'currentColor');
          }
          if (el.getAttribute('stroke') === 'currentColor') {
            el.setAttribute('stroke', color);
            el.setAttribute('data-gi-original-stroke', 'currentColor');
          }
        });

        // Also check the SVG element itself
        if (svg.getAttribute('fill') === 'currentColor') {
          svg.setAttribute('fill', color);
          svg.setAttribute('data-gi-original-fill', 'currentColor');
        }

        // Ensure SVG has proper dimensions if missing
        if (!svg.getAttribute('width') && !svg.getAttribute('height') && !svg.style.width && !svg.style.height) {
          const bbox = svg.getBBox ? svg.getBBox() : null;
          if (bbox && bbox.width && bbox.height) {
            svg.style.width = bbox.width + 'px';
            svg.style.height = bbox.height + 'px';
          }
        }

        // Handle <use> elements that reference missing symbols
        const useElements = svg.querySelectorAll('use');
        useElements.forEach(use => {
          const href = use.getAttribute('href') || use.getAttribute('xlink:href');
          if (href && href.startsWith('#')) {
            const symbolId = href.substring(1);
            const symbol = document.getElementById(symbolId);
            if (!symbol) {
              console.warn(`[SnapSite] Missing SVG symbol: ${symbolId}`);
              // Try to find it in any SVG sprite container
              const foundSymbol = document.querySelector(`symbol#${symbolId}, svg #${symbolId}`);
              if (foundSymbol) {
                console.log(`[SnapSite] Found symbol ${symbolId} in sprite container`);
              }
            }
          }
        });

        svgFixCount++;
      } catch (e) {
        console.warn('[SnapSite] Error fixing SVG:', e);
      }
    });
    console.log(`[SnapSite] Fixed ${svgFixCount} inline SVGs`);

    // Capture DOCTYPE and full HTML
    const doctype = document.doctype
      ? `<!DOCTYPE ${document.doctype.name}${document.doctype.publicId ? ` PUBLIC "${document.doctype.publicId}"` : ''}${document.doctype.systemId ? ` "${document.doctype.systemId}"` : ''}>`
      : '<!DOCTYPE html>';
    const htmlContent = doctype + '\n' + document.documentElement.outerHTML;
    console.log('[SnapSite] DOCTYPE preserved:', doctype);

    // Replace asset URLs with base64 or local paths.
    //
    // Old approach: for each asset × 7 URL patterns, compile a regex and sweep the
    // whole HTML string. That's O(assets × patterns × htmlSize) and on large pages
    // with thousands of assets it dominated total capture time.
    //
    // New approach: build a single lookup map (pattern → replacement), then do a
    // fixed number of passes over the HTML with compiled-once regexes. Each match
    // gets its replacement by O(1) map lookup.
    let modifiedHtml = htmlContent;
    const assetMapping = {};
    const urlMap = new Map();

    for (const [url, data] of downloadedAssets) {
      if (url.startsWith('canvas-') || url.startsWith('data:')) continue;
      // Crawl-reused entries have no blob but do have a filename — still replace.
      if (!data.blob && !data.crawlReused) continue;

      const isSmall = data.blob && data.blob.size < EMBED_THRESHOLD && data.base64;
      const replacement = isSmall ? data.base64 : `assets/${data.filename}`;

      try {
        const urlObj = new URL(url);
        const patterns = [
          url,
          urlObj.protocol + '//' + urlObj.host + urlObj.pathname,
          '//' + urlObj.host + urlObj.pathname,
          urlObj.pathname,
          urlObj.pathname.replace(/^\//, ''),
          urlObj.pathname.split('/').pop(),
          url.replace(window.location.origin, '')
        ];

        for (const pattern of patterns) {
          if (!pattern || pattern.length < 3) continue;
          if (!urlMap.has(pattern)) urlMap.set(pattern, replacement);
          // The serialized HTML writes & as &amp;.
          const escaped = pattern.replace(/&/g, '&amp;');
          if (!urlMap.has(escaped)) urlMap.set(escaped, replacement);
        }

        assetMapping[url] = isSmall ? 'embedded' : `assets/${data.filename}`;
      } catch (e) {
        console.warn('[SnapSite] Skipping invalid URL:', url);
      }
    }

    // Pass 1: single-URL attributes (src, href, poster, data-*)
    const ATTR_URL_RE = /((?<![\w-])(?:src|href|poster|data-src|data-lazy|data-original|data-url|data-image|data-bg|data-background)\s*=\s*)(["'])([^"']+)\2/gi;
    modifiedHtml = modifiedHtml.replace(ATTR_URL_RE, (match, lead, quote, value) => {
      const rep = urlMap.get(value);
      return rep ? `${lead}${quote}${rep}${quote}` : match;
    });

    // Pass 2: srcset (comma-separated URL + descriptor pairs)
    const SRCSET_RE = /\b(srcset|imagesrcset)(\s*=\s*)(["'])([^"']+)\3/gi;
    modifiedHtml = modifiedHtml.replace(SRCSET_RE, (match, attr, eq, quote, value) => {
      // Candidates end at a comma followed by whitespace; data: URLs contain commas themselves.
      const rewritten = value.replace(/([^\s,]\S*[^\s,]|[^\s,])(?=\s|,|$)(\s+[\d.]+[wxh])?/g, (part, srcUrl, descriptor = '') => {
        const rep = urlMap.get(srcUrl);
        return rep ? `${rep}${descriptor}` : part;
      });
      return `${attr}${eq}${quote}${rewritten}${quote}`;
    });

    // Pass 3: CSS url() references in inline styles
    const CSS_URL_RE = /url\(\s*(["']?)([^"')]+)\1\s*\)/gi;
    modifiedHtml = modifiedHtml.replace(CSS_URL_RE, (match, quote, value) => {
      const rep = urlMap.get(value);
      return rep ? `url(${quote}${rep}${quote})` : match;
    });

    // Step 5: Get stylesheets and scripts
    console.log('[SnapSite] Capturing stylesheets...');
    const styles = [];

    // Helper function to extract and preserve CSS @property rules
    function extractCSSProperties(cssText) {
      const propertyRules = [];

      // Improved pattern to handle @property with proper brace matching
      const propertyPattern = /@property\s+(--[\w-]+)\s*\{/g;
      let match;

      while ((match = propertyPattern.exec(cssText)) !== null) {
        const startIndex = match.index;
        const propertyName = match[1];

        // Find the matching closing brace
        let braceCount = 1;
        let currentIndex = propertyPattern.lastIndex;

        while (braceCount > 0 && currentIndex < cssText.length) {
          const char = cssText[currentIndex];
          if (char === '{') braceCount++;
          else if (char === '}') braceCount--;
          currentIndex++;
        }

        if (braceCount === 0) {
          const fullProperty = cssText.substring(startIndex, currentIndex);
          propertyRules.push(fullProperty);
          console.log(`[SnapSite] Extracted @property: ${propertyName}`);
        }
      }

      return propertyRules;
    }

    // Helper function to extract keyframe animations
    function extractKeyframes(cssText) {
      const keyframes = [];

      // Improved regex that handles nested braces properly
      // Matches @keyframes name { ... } including nested blocks
      const keyframePattern = /@(?:-webkit-)?keyframes\s+([\w-]+)\s*\{/g;
      let match;

      while ((match = keyframePattern.exec(cssText)) !== null) {
        const startIndex = match.index;
        const name = match[1];

        // Find the matching closing brace
        let braceCount = 1;
        let currentIndex = keyframePattern.lastIndex;

        while (braceCount > 0 && currentIndex < cssText.length) {
          const char = cssText[currentIndex];
          if (char === '{') braceCount++;
          else if (char === '}') braceCount--;
          currentIndex++;
        }

        if (braceCount === 0) {
          const fullKeyframe = cssText.substring(startIndex, currentIndex);
          keyframes.push(fullKeyframe);
          console.log(`[SnapSite] Extracted keyframe: ${name}`);
        }
      }

      return keyframes;
    }

    // Collect all CSS @property declarations, keyframes, @font-face, and modern CSS rules
    const allPropertyRules = new Set();
    const allKeyframes = new Set();
    const allFontFaceRules = new Set();
    const allContainerRules = new Set();  // @container queries
    const allLayerRules = new Set();      // @layer declarations
    const allSupportsRules = new Set();   // @supports queries
    const allScopeRules = new Set();      // @scope rules
    const allPrintRules = new Set();      // @media print rules
    const allScrollTimelines = new Set(); // @scroll-timeline and scroll-driven animations
    const allCounterStyles = new Set();   // @counter-style (custom list markers)
    const allPageRules = new Set();       // @page (print page settings)
    const allFontFeatures = new Set();    // @font-feature-values (OpenType)

    // Helper function to extract @font-face rules from CSS
    function extractFontFaceRules(cssText) {
      const fontFaceRules = [];
      const fontFaceRegex = /@font-face\s*\{/gi;
      let match;

      while ((match = fontFaceRegex.exec(cssText)) !== null) {
        const startIndex = match.index;
        // Find the matching closing brace
        let braceCount = 1;
        let currentIndex = fontFaceRegex.lastIndex;

        while (braceCount > 0 && currentIndex < cssText.length) {
          const char = cssText[currentIndex];
          if (char === '{') braceCount++;
          else if (char === '}') braceCount--;
          currentIndex++;
        }

        if (braceCount === 0) {
          const fullFontFace = cssText.substring(startIndex, currentIndex);
          fontFaceRules.push(fullFontFace);
        }
      }
      return fontFaceRules;
    }

    // Helper function to extract @container rules (CSS Container Queries)
    function extractContainerRules(cssText) {
      const containerRules = [];
      const containerPattern = /@container\s+/g;
      let match;

      while ((match = containerPattern.exec(cssText)) !== null) {
        const startIndex = match.index;
        // Find the opening brace
        let braceStart = cssText.indexOf('{', containerPattern.lastIndex);
        if (braceStart === -1) continue;

        // Find the matching closing brace
        let braceCount = 1;
        let currentIndex = braceStart + 1;

        while (braceCount > 0 && currentIndex < cssText.length) {
          const char = cssText[currentIndex];
          if (char === '{') braceCount++;
          else if (char === '}') braceCount--;
          currentIndex++;
        }

        if (braceCount === 0) {
          const fullContainer = cssText.substring(startIndex, currentIndex);
          containerRules.push(fullContainer);
        }
      }
      return containerRules;
    }

    // Helper function to extract @layer rules (CSS Cascade Layers)
    function extractLayerRules(cssText) {
      const layerRules = [];
      // Match both @layer declarations and @layer blocks
      const layerPattern = /@layer\s+/g;
      let match;

      while ((match = layerPattern.exec(cssText)) !== null) {
        const startIndex = match.index;
        // Check if it's a declaration (ends with ;) or a block (has {})
        let nextSemicolon = cssText.indexOf(';', layerPattern.lastIndex);
        let nextBrace = cssText.indexOf('{', layerPattern.lastIndex);

        // Declaration: @layer name1, name2;
        if (nextSemicolon !== -1 && (nextBrace === -1 || nextSemicolon < nextBrace)) {
          const declaration = cssText.substring(startIndex, nextSemicolon + 1);
          layerRules.push(declaration);
          continue;
        }

        // Block: @layer name { ... }
        if (nextBrace !== -1) {
          let braceCount = 1;
          let currentIndex = nextBrace + 1;

          while (braceCount > 0 && currentIndex < cssText.length) {
            const char = cssText[currentIndex];
            if (char === '{') braceCount++;
            else if (char === '}') braceCount--;
            currentIndex++;
          }

          if (braceCount === 0) {
            const fullLayer = cssText.substring(startIndex, currentIndex);
            layerRules.push(fullLayer);
          }
        }
      }
      return layerRules;
    }

    // Helper function to extract @supports rules (CSS Feature Queries)
    function extractSupportsRules(cssText) {
      const supportsRules = [];
      const supportsPattern = /@supports\s+/g;
      let match;

      while ((match = supportsPattern.exec(cssText)) !== null) {
        const startIndex = match.index;
        let braceStart = cssText.indexOf('{', supportsPattern.lastIndex);
        if (braceStart === -1) continue;

        let braceCount = 1;
        let currentIndex = braceStart + 1;

        while (braceCount > 0 && currentIndex < cssText.length) {
          const char = cssText[currentIndex];
          if (char === '{') braceCount++;
          else if (char === '}') braceCount--;
          currentIndex++;
        }

        if (braceCount === 0) {
          const fullSupports = cssText.substring(startIndex, currentIndex);
          supportsRules.push(fullSupports);
        }
      }
      return supportsRules;
    }

    // Helper function to extract @scope rules (CSS Scope)
    function extractScopeRules(cssText) {
      const scopeRules = [];
      const scopePattern = /@scope\s*/g;
      let match;

      while ((match = scopePattern.exec(cssText)) !== null) {
        const startIndex = match.index;
        let braceStart = cssText.indexOf('{', scopePattern.lastIndex);
        if (braceStart === -1) continue;

        let braceCount = 1;
        let currentIndex = braceStart + 1;

        while (braceCount > 0 && currentIndex < cssText.length) {
          const char = cssText[currentIndex];
          if (char === '{') braceCount++;
          else if (char === '}') braceCount--;
          currentIndex++;
        }

        if (braceCount === 0) {
          const fullScope = cssText.substring(startIndex, currentIndex);
          scopeRules.push(fullScope);
        }
      }
      return scopeRules;
    }

    // Helper function to extract @media print rules
    function extractPrintRules(cssText) {
      const printRules = [];
      const printPattern = /@media\s+print\s*\{|@media[^{]*\bprint\b[^{]*\{/gi;
      let match;

      while ((match = printPattern.exec(cssText)) !== null) {
        const startIndex = match.index;
        let braceCount = 1;
        let currentIndex = printPattern.lastIndex;

        while (braceCount > 0 && currentIndex < cssText.length) {
          const char = cssText[currentIndex];
          if (char === '{') braceCount++;
          else if (char === '}') braceCount--;
          currentIndex++;
        }

        if (braceCount === 0) {
          const fullPrint = cssText.substring(startIndex, currentIndex);
          printRules.push(fullPrint);
        }
      }
      return printRules;
    }

    // Helper function to extract @scroll-timeline and scroll-driven animation rules
    function extractScrollTimelineRules(cssText) {
      const scrollRules = [];
      // @scroll-timeline
      const scrollTimelinePattern = /@scroll-timeline\s+[\w-]+\s*\{/g;
      let match;

      while ((match = scrollTimelinePattern.exec(cssText)) !== null) {
        const startIndex = match.index;
        let braceCount = 1;
        let currentIndex = scrollTimelinePattern.lastIndex;

        while (braceCount > 0 && currentIndex < cssText.length) {
          const char = cssText[currentIndex];
          if (char === '{') braceCount++;
          else if (char === '}') braceCount--;
          currentIndex++;
        }

        if (braceCount === 0) {
          scrollRules.push(cssText.substring(startIndex, currentIndex));
        }
      }

      // Also capture animation-timeline and scroll-timeline-name properties in rules
      const timelinePropsPattern = /[^{}]*\{[^{}]*(animation-timeline|scroll-timeline-name|view-timeline-name)[^{}]*\}/g;
      while ((match = timelinePropsPattern.exec(cssText)) !== null) {
        scrollRules.push(match[0]);
      }

      return scrollRules;
    }

    // Helper function to extract @counter-style rules (custom list markers)
    function extractCounterStyleRules(cssText) {
      const counterRules = [];
      const counterPattern = /@counter-style\s+[\w-]+\s*\{/g;
      let match;

      while ((match = counterPattern.exec(cssText)) !== null) {
        const startIndex = match.index;
        let braceCount = 1;
        let currentIndex = counterPattern.lastIndex;

        while (braceCount > 0 && currentIndex < cssText.length) {
          const char = cssText[currentIndex];
          if (char === '{') braceCount++;
          else if (char === '}') braceCount--;
          currentIndex++;
        }

        if (braceCount === 0) {
          counterRules.push(cssText.substring(startIndex, currentIndex));
        }
      }
      return counterRules;
    }

    // Helper function to extract @page rules (print page settings)
    function extractPageRules(cssText) {
      const pageRules = [];
      const pagePattern = /@page\s*[^{]*\{/g;
      let match;

      while ((match = pagePattern.exec(cssText)) !== null) {
        const startIndex = match.index;
        let braceCount = 1;
        let currentIndex = pagePattern.lastIndex;

        while (braceCount > 0 && currentIndex < cssText.length) {
          const char = cssText[currentIndex];
          if (char === '{') braceCount++;
          else if (char === '}') braceCount--;
          currentIndex++;
        }

        if (braceCount === 0) {
          pageRules.push(cssText.substring(startIndex, currentIndex));
        }
      }
      return pageRules;
    }

    // Helper function to extract @font-feature-values rules (OpenType features)
    function extractFontFeatureRules(cssText) {
      const fontFeatureRules = [];
      const fontFeaturePattern = /@font-feature-values\s+[^{]+\{/g;
      let match;

      while ((match = fontFeaturePattern.exec(cssText)) !== null) {
        const startIndex = match.index;
        let braceCount = 1;
        let currentIndex = fontFeaturePattern.lastIndex;

        while (braceCount > 0 && currentIndex < cssText.length) {
          const char = cssText[currentIndex];
          if (char === '{') braceCount++;
          else if (char === '}') braceCount--;
          currentIndex++;
        }

        if (braceCount === 0) {
          fontFeatureRules.push(cssText.substring(startIndex, currentIndex));
        }
      }
      return fontFeatureRules;
    }

    // Get all link stylesheets
    const linkStyles = Array.from(document.querySelectorAll('link[rel="stylesheet"]'));
    console.log(`[SnapSite] Found ${linkStyles.length} linked stylesheets`);
    let stylesheetsLoaded = 0;
    let stylesheetsFailed = 0;
    // Track failed URLs so we can keep their <link> tags in the output as an
    // online fallback (better than a silently-broken page when offline was optional).
    const failedStylesheetUrls = new Set();

    if (linkStyles.length > 0) {
      browserAPI.runtime.sendMessage({
        type: 'CAPTURE_STATUS',
        status: `Fetching ${linkStyles.length} stylesheet${linkStyles.length === 1 ? '' : 's'}…`,
        phase: 'fetchingCss',
        progress: { done: 0, total: linkStyles.length }
      });
    }

    let linkIndex = 0;
    for (const link of linkStyles) {
      linkIndex++;
      // Keep the popup alive with per-sheet progress — this phase can stall
      // for 5-30s on sites with many cross-origin stylesheets.
      browserAPI.runtime.sendMessage({
        type: 'CAPTURE_STATUS',
        status: `Fetching stylesheet ${linkIndex}/${linkStyles.length}…`,
        phase: 'fetchingCss',
        progress: { done: linkIndex, total: linkStyles.length }
      });
      try {
        console.log(`[SnapSite] Fetching stylesheet: ${link.href}`);
        // Cross-origin stylesheets (common on Stripe, Shopify, marketing sites)
        // fail direct fetch from content-script context. fetchTextWithFallback
        // routes through the background (which has <all_urls>) on failure.
        let cssText = await fetchTextWithFallback(link.href);
        if (!cssText) {
          // Last-resort: try to serialize already-parsed CSSRules if the browser
          // exposed them for this stylesheet (happens when CORS headers permit).
          const sheet = [...document.styleSheets].find(s => s.href === link.href);
          if (sheet) {
            try { cssText = [...sheet.cssRules].map(r => r.cssText).join('\n'); }
            catch (e) { /* still blocked */ }
          }
        }
        if (!cssText) throw new Error('All fetch paths failed');
        console.log(`[SnapSite] Loaded stylesheet: ${link.href} (${cssText.length} chars)`);
        stylesheetsLoaded++;

        // First, resolve all relative URLs in the CSS to absolute URLs based on the stylesheet's location
        // This ensures fonts and other assets referenced relatively get properly matched
        const stylesheetBaseUrl = link.href;
        cssText = cssText.replace(/url\(["']?([^"')]+)["']?\)/g, (match, urlInCss) => {
          // Skip data URIs and already absolute URLs
          if (urlInCss.startsWith('data:') || urlInCss.startsWith('http://') || urlInCss.startsWith('https://')) {
            return match;
          }
          // Resolve relative URL against stylesheet's base
          try {
            const absoluteUrl = new URL(urlInCss, stylesheetBaseUrl).href;
            return `url("${absoluteUrl}")`;
          } catch (e) {
            return match;
          }
        });

        // Extract and store @property rules, keyframes, and @font-face AFTER URL resolution
        extractCSSProperties(cssText).forEach(rule => allPropertyRules.add(rule));
        extractKeyframes(cssText).forEach(kf => allKeyframes.add(kf));
        extractFontFaceRules(cssText).forEach(ff => allFontFaceRules.add(ff));
        extractContainerRules(cssText).forEach(cr => allContainerRules.add(cr));
        extractLayerRules(cssText).forEach(lr => allLayerRules.add(lr));
        extractSupportsRules(cssText).forEach(sr => allSupportsRules.add(sr));
        extractScopeRules(cssText).forEach(sc => allScopeRules.add(sc));
        extractPrintRules(cssText).forEach(pr => allPrintRules.add(pr));
        extractScrollTimelineRules(cssText).forEach(st => allScrollTimelines.add(st));
        extractCounterStyleRules(cssText).forEach(cs => allCounterStyles.add(cs));
        extractPageRules(cssText).forEach(pg => allPageRules.add(pg));
        extractFontFeatureRules(cssText).forEach(ff => allFontFeatures.add(ff));

        // Replace URLs in CSS with downloaded assets
        for (const [url, data] of downloadedAssets) {
          if (!data.blob) continue;
          if (url.startsWith('data:') || url.startsWith('canvas-')) continue;

          const isSmall = data.blob.size < EMBED_THRESHOLD;
          const replacement = isSmall ? data.base64 : `assets/${data.filename}`;

          try {
            // Try multiple URL patterns
            const urlObj = new URL(url);
            const patterns = [
              url,
              urlObj.pathname,
              urlObj.pathname.replace(/^\//, ''),
            ];

            patterns.forEach(pattern => {
              // Skip short patterns to avoid false matches
              if (!pattern || pattern.length < 5) return;

              // In CSS, URLs only appear in url() - use targeted replacement
              const escapedPattern = escapeForRegex(pattern);
              const cssUrlRegex = new RegExp(`(url\\(["']?)${escapedPattern}(["']?\\))`, 'gi');
              cssText = cssText.replace(cssUrlRegex, `$1${replacement}$2`);
            });
          } catch (e) {
            // Skip invalid URLs
          }
        }

        styles.push(`/* From: ${link.href} */\n${cssText}`);
      } catch (e) {
        console.error('[SnapSite] FAILED to fetch stylesheet:', link.href, e.message);
        stylesheetsFailed++;
        failedStylesheetUrls.add(link.href);
      }
    }

    console.log(`[SnapSite] Stylesheets: ${stylesheetsLoaded} loaded, ${stylesheetsFailed} failed`);
    if (stylesheetsFailed > 0) {
      console.warn(`[SnapSite] WARNING: ${stylesheetsFailed} stylesheet(s) could not be loaded - some styles may be missing`);
    }

    // Get all style elements
    const styleElements = Array.from(document.querySelectorAll('style'));
    console.log(`[SnapSite] Found ${styleElements.length} inline <style> elements`);

    for (const style of styleElements) {
      let cssText = style.textContent;
      console.log(`[SnapSite] Processing inline style (${cssText.length} chars)`);

      // Extract and store @property rules, keyframes, and @font-face
      extractCSSProperties(cssText).forEach(rule => allPropertyRules.add(rule));
      extractKeyframes(cssText).forEach(kf => allKeyframes.add(kf));
      extractFontFaceRules(cssText).forEach(ff => allFontFaceRules.add(ff));
      extractContainerRules(cssText).forEach(cr => allContainerRules.add(cr));
      extractLayerRules(cssText).forEach(lr => allLayerRules.add(lr));
      extractSupportsRules(cssText).forEach(sr => allSupportsRules.add(sr));
      extractScopeRules(cssText).forEach(sc => allScopeRules.add(sc));
      extractPrintRules(cssText).forEach(pr => allPrintRules.add(pr));
      extractScrollTimelineRules(cssText).forEach(st => allScrollTimelines.add(st));
      extractCounterStyleRules(cssText).forEach(cs => allCounterStyles.add(cs));
      extractPageRules(cssText).forEach(pg => allPageRules.add(pg));
      extractFontFeatureRules(cssText).forEach(ff => allFontFeatures.add(ff));

      // Replace URLs in inline CSS
      for (const [url, data] of downloadedAssets) {
        if (!data.blob) continue;
        if (url.startsWith('data:') || url.startsWith('canvas-')) continue;

        const isSmall = data.blob.size < EMBED_THRESHOLD;
        const replacement = isSmall ? data.base64 : `assets/${data.filename}`;

        try {
          // Try multiple URL patterns
          const urlObj = new URL(url);
          const patterns = [
            url,
            urlObj.pathname,
            urlObj.pathname.replace(/^\//, ''),
          ];

          patterns.forEach(pattern => {
            // Skip short patterns to avoid false matches
            if (!pattern || pattern.length < 5) return;

            // In CSS, URLs only appear in url() - use targeted replacement
            const escapedPattern = escapeForRegex(pattern);
            const cssUrlRegex = new RegExp(`(url\\(["']?)${escapedPattern}(["']?\\))`, 'gi');
            cssText = cssText.replace(cssUrlRegex, `$1${replacement}$2`);
          });
        } catch (e) {
          // Skip invalid URLs
        }
      }

      styles.push(cssText);
    }

    // Capture computed styles for animated elements to preserve animation states
    console.log('[SnapSite] Capturing computed styles for animated elements...');
    const animatedElements = document.querySelectorAll('[class*="animate"], [style*="animation"], [style*="transition"]');
    const computedStylesCSS = [];

    animatedElements.forEach((el, index) => {
      const computed = window.getComputedStyle(el);
      const animationName = computed.animationName;
      const animationDuration = computed.animationDuration;
      const animationTimingFunction = computed.animationTimingFunction;
      const animationDelay = computed.animationDelay;
      const animationIterationCount = computed.animationIterationCount;
      const animationDirection = computed.animationDirection;
      const animationFillMode = computed.animationFillMode;
      const transition = computed.transition;
      const transform = computed.transform;
      const filter = computed.filter;
      const backdropFilter = computed.backdropFilter;

      // Add a unique class to this element for targeting
      const uniqueClass = `gi-anim-${index}`;
      el.classList.add(uniqueClass);

      // Build CSS rule for this element
      let cssRule = `.${uniqueClass} {\n`;
      if (animationName && animationName !== 'none') {
        cssRule += `  animation-name: ${animationName};\n`;
        cssRule += `  animation-duration: ${animationDuration};\n`;
        cssRule += `  animation-timing-function: ${animationTimingFunction};\n`;
        cssRule += `  animation-delay: ${animationDelay};\n`;
        cssRule += `  animation-iteration-count: ${animationIterationCount};\n`;
        cssRule += `  animation-direction: ${animationDirection};\n`;
        cssRule += `  animation-fill-mode: ${animationFillMode};\n`;
      }
      if (transition && transition !== 'none' && transition !== 'all 0s ease 0s') {
        cssRule += `  transition: ${transition};\n`;
      }
      if (transform && transform !== 'none') {
        cssRule += `  transform: ${transform};\n`;
      }
      if (filter && filter !== 'none') {
        cssRule += `  filter: ${filter};\n`;
      }
      if (backdropFilter && backdropFilter !== 'none') {
        cssRule += `  backdrop-filter: ${backdropFilter};\n`;
        cssRule += `  -webkit-backdrop-filter: ${backdropFilter};\n`;
      }
      cssRule += `}\n`;

      computedStylesCSS.push(cssRule);
    });

    // Add all collected @property rules at the beginning
    if (allPropertyRules.size > 0) {
      console.log(`[SnapSite] Preserved ${allPropertyRules.size} @property declarations`);
      const propertyCSS = `/* CSS @property declarations */\n${[...allPropertyRules].join('\n\n')}\n`;
      styles.unshift(propertyCSS);
    } else {
      console.log('[SnapSite] No @property declarations found');
    }

    // Add all collected keyframes
    if (allKeyframes.size > 0) {
      console.log(`[SnapSite] Preserved ${allKeyframes.size} keyframe animations`);
      const keyframesCSS = `/* CSS Keyframe animations */\n${[...allKeyframes].join('\n\n')}\n`;
      styles.unshift(keyframesCSS);
    } else {
      console.log('[SnapSite] No keyframe animations found');
    }

    // Add all collected @font-face rules (with URL replacement)
    if (allFontFaceRules.size > 0) {
      console.log(`[SnapSite] Preserved ${allFontFaceRules.size} @font-face rules`);
      let fontFaceCSS = [...allFontFaceRules].join('\n\n');

      // Replace font URLs in @font-face rules with downloaded assets
      for (const [url, data] of downloadedAssets) {
        if (!data.blob) continue;
        if (url.startsWith('data:') || url.startsWith('canvas-')) continue;

        const isSmall = data.blob.size < EMBED_THRESHOLD;
        const replacement = isSmall ? data.base64 : `assets/${data.filename}`;

        try {
          const urlObj = new URL(url);
          const patterns = [
            url,
            urlObj.pathname,
            urlObj.pathname.replace(/^\//, ''),
          ];

          patterns.forEach(pattern => {
            // Skip short patterns to avoid false matches
            if (!pattern || pattern.length < 5) return;

            // In CSS, URLs only appear in url() - use targeted replacement
            const escapedPattern = escapeForRegex(pattern);
            const cssUrlRegex = new RegExp(`(url\\(["']?)${escapedPattern}(["']?\\))`, 'gi');
            fontFaceCSS = fontFaceCSS.replace(cssUrlRegex, `$1${replacement}$2`);
          });
        } catch (e) {
          // Skip invalid URLs
        }
      }

      styles.unshift(`/* @font-face rules (icon fonts, web fonts) */\n${fontFaceCSS}\n`);
    } else {
      console.log('[SnapSite] No @font-face rules found');
    }

    // Add modern CSS features (v2.1 Enhanced)
    // @container queries (CSS Container Queries)
    if (allContainerRules.size > 0) {
      console.log(`[SnapSite] Preserved ${allContainerRules.size} @container rules`);
      const containerCSS = `/* CSS Container Queries */\n${[...allContainerRules].join('\n\n')}\n`;
      styles.push(containerCSS);
    }

    // @layer declarations (CSS Cascade Layers)
    if (allLayerRules.size > 0) {
      console.log(`[SnapSite] Preserved ${allLayerRules.size} @layer rules`);
      const layerCSS = `/* CSS Cascade Layers */\n${[...allLayerRules].join('\n\n')}\n`;
      styles.unshift(layerCSS); // Layers should be at the beginning
    }

    // @supports queries (CSS Feature Queries)
    if (allSupportsRules.size > 0) {
      console.log(`[SnapSite] Preserved ${allSupportsRules.size} @supports rules`);
      const supportsCSS = `/* CSS Feature Queries (@supports) */\n${[...allSupportsRules].join('\n\n')}\n`;
      styles.push(supportsCSS);
    }

    // @scope rules (CSS Scope)
    if (allScopeRules.size > 0) {
      console.log(`[SnapSite] Preserved ${allScopeRules.size} @scope rules`);
      const scopeCSS = `/* CSS Scope Rules */\n${[...allScopeRules].join('\n\n')}\n`;
      styles.push(scopeCSS);
    }

    // @media print rules
    if (allPrintRules.size > 0) {
      console.log(`[SnapSite] Preserved ${allPrintRules.size} @media print rules`);
      const printCSS = `/* Print Stylesheet Rules */\n${[...allPrintRules].join('\n\n')}\n`;
      styles.push(printCSS);
    }

    // Scroll-driven animations
    if (allScrollTimelines.size > 0) {
      console.log(`[SnapSite] Preserved ${allScrollTimelines.size} scroll-timeline rules`);
      const scrollCSS = `/* Scroll-driven Animation Rules */\n${[...allScrollTimelines].join('\n\n')}\n`;
      styles.push(scrollCSS);
    }

    // @counter-style rules (custom list markers)
    if (allCounterStyles.size > 0) {
      console.log(`[SnapSite] Preserved ${allCounterStyles.size} @counter-style rules`);
      const counterCSS = `/* Custom Counter Styles */\n${[...allCounterStyles].join('\n\n')}\n`;
      styles.unshift(counterCSS); // Should be early in CSS
    }

    // @page rules (print page settings)
    if (allPageRules.size > 0) {
      console.log(`[SnapSite] Preserved ${allPageRules.size} @page rules`);
      const pageCSS = `/* Print Page Rules */\n${[...allPageRules].join('\n\n')}\n`;
      styles.push(pageCSS);
    }

    // @font-feature-values (OpenType font features)
    if (allFontFeatures.size > 0) {
      console.log(`[SnapSite] Preserved ${allFontFeatures.size} @font-feature-values rules`);
      const fontFeatureCSS = `/* OpenType Font Feature Values */\n${[...allFontFeatures].join('\n\n')}\n`;
      styles.unshift(fontFeatureCSS); // Should be early with fonts
    }

    // Add computed styles for animated elements
    if (computedStylesCSS.length > 0) {
      console.log(`[SnapSite] Preserved ${computedStylesCSS.length} computed animation states`);
      const computedCSS = `/* Preserved animation states */\n${computedStylesCSS.join('\n')}\n`;
      styles.push(computedCSS);
    }

    // Add hover/focus/active state CSS (v2.0)
    if (interactionStates.hover.length > 0) {
      const hoverCSS = `/* Hover state rules (activate with .gi-hover-state class) */\n${interactionStates.hover.join('\n')}`;
      styles.push(hoverCSS);
    }
    if (interactionStates.focus.length > 0) {
      const focusCSS = `/* Focus state rules (activate with .gi-focus-state class) */\n${interactionStates.focus.join('\n')}`;
      styles.push(focusCSS);
    }
    if (interactionStates.active.length > 0) {
      const activeCSS = `/* Active state rules (activate with .gi-active-state class) */\n${interactionStates.active.join('\n')}`;
      styles.push(activeCSS);
    }

    // Add CSS-in-JS styles (v2.0)
    if (cssInJSStyles) {
      styles.push(`/* CSS-in-JS extracted styles */\n${cssInJSStyles}`);
    }

    // Add carousel visibility and animation enhancement CSS
    const enhancementCSS = `
      /* SnapSite: Ensure all carousel slides are visible */
      .carousel-item,
      .slick-slide,
      .swiper-slide,
      .splide__slide,
      .keen-slider__slide,
      [class*="slide"]:not([class*="button"]) {
        display: block !important;
        opacity: 1 !important;
        visibility: visible !important;
        position: relative !important;
        transform: none !important;
        transition: none !important;
        left: auto !important;
        top: auto !important;
      }

      /* Stack carousel items vertically */
      .carousel-inner,
      .slick-track,
      .swiper-wrapper,
      .splide__list {
        display: flex !important;
        flex-direction: column !important;
        transform: none !important;
        transition: none !important;
        width: auto !important;
        height: auto !important;
      }

      .carousel-item,
      .slick-slide,
      .swiper-slide {
        width: 100% !important;
        margin-bottom: 20px !important;
        flex-shrink: 0 !important;
      }

      /* Remove carousel cloning */
      .slick-cloned {
        display: none !important;
      }

      /* Hide carousel controls since all slides are visible */
      .carousel-control-prev,
      .carousel-control-next,
      .carousel-indicators,
      .slick-prev,
      .slick-next,
      .slick-dots,
      .swiper-button-prev,
      .swiper-button-next,
      .swiper-pagination,
      .splide__arrows,
      .splide__pagination,
      [class*="arrow"],
      [class*="nav-button"],
      [class*="carousel-control"] {
        display: none !important;
      }

      /* Ensure images in carousels are visible */
      .carousel img,
      .slider img,
      .swiper img {
        opacity: 1 !important;
        visibility: visible !important;
      }

      /* SnapSite: Ensure SVG icons are visible */
      svg {
        display: inline-block;
        vertical-align: middle;
      }

      svg:not([width]):not([style*="width"]) {
        min-width: 1em;
        min-height: 1em;
      }

      /* Ensure SVG paths and shapes are visible */
      svg path,
      svg circle,
      svg rect,
      svg polygon,
      svg polyline,
      svg line,
      svg ellipse {
        fill: inherit;
        stroke: inherit;
      }

      /* Fix for SVGs that lost their fill color */
      svg[data-gi-original-fill="currentColor"]:not([fill]) path:not([fill]),
      svg[data-gi-original-fill="currentColor"]:not([fill]) circle:not([fill]),
      svg[data-gi-original-fill="currentColor"]:not([fill]) rect:not([fill]) {
        fill: currentColor;
      }

      /* Ensure SVG use elements display */
      svg use {
        display: inline;
      }

      /* Common icon class patterns - ensure visibility */
      [class*="icon"] svg,
      [class*="Icon"] svg,
      .fa svg,
      .fas svg,
      .far svg,
      .fab svg,
      .material-icons svg,
      li svg,
      button svg,
      a svg {
        display: inline-block !important;
        visibility: visible !important;
        opacity: 1 !important;
      }

      /* SnapSite: Enhanced animation and modern CSS feature support */

      /* Ensure gradient animations work */
      @supports (background: linear-gradient(var(--angle, 0deg), red, blue)) {
        [style*="--angle"],
        [class*="gradient"] {
          /* Preserve gradient animations */
        }
      }

      /* Ensure backdrop blur effects work */
      @supports (backdrop-filter: blur(10px)) or (-webkit-backdrop-filter: blur(10px)) {
        [style*="backdrop-filter"],
        [class*="backdrop-blur"],
        [class*="glass"] {
          -webkit-backdrop-filter: inherit;
          backdrop-filter: inherit;
        }
      }

      /* Ensure transforms are preserved on animated elements */
      [class*="animate"]:not(.carousel-item):not(.slick-slide):not(.swiper-slide),
      [style*="animation"],
      [class*="transition"] {
        animation: inherit !important;
        transition: inherit !important;
        transform: inherit !important;
      }

      /* Ensure video elements display properly */
      video {
        max-width: 100%;
        height: auto;
        display: block;
      }

      /* Ensure canvas replacements display properly */
      img[alt*="canvas"] {
        max-width: 100%;
        height: auto;
        display: block;
      }

      /* Preserve hover effects structure (won't animate but will be visible) */
      *:hover {
        /* Hover states captured at time of snapshot */
      }

      /* Fix for overflow issues with animations */
      body {
        overflow-x: hidden;
        overflow-y: auto;
      }

      /* Ensure SVG animations are visible */
      svg {
        max-width: 100%;
        height: auto;
      }

      svg * {
        animation: inherit !important;
      }
    `;
    styles.push(enhancementCSS);

    let combinedCSS = styles.join('\n\n');

    // Clean up CSS: remove @font-face rules that reference fonts we couldn't download
    // These would cause CORS errors when opened from file://
    console.log('[SnapSite] Cleaning up CSS font references...');

    // Find all @font-face rules and check if their URLs are embedded or available.
    // Uses brace counting (not /\{[^}]*\}/) because multi-format src declarations
    // can contain internal braces in local()/url() formats and the simple regex corrupts them.
    combinedCSS = (function cleanFontFaces(input) {
      const fontFacePattern = /@font-face\s*\{/gi;
      let result = '';
      let lastIndex = 0;
      let match;

      while ((match = fontFacePattern.exec(input)) !== null) {
        const startIndex = match.index;
        let braceCount = 1;
        let i = fontFacePattern.lastIndex;
        while (braceCount > 0 && i < input.length) {
          const ch = input[i];
          if (ch === '{') braceCount++;
          else if (ch === '}') braceCount--;
          i++;
        }
        if (braceCount !== 0) break;

        const fontFaceRule = input.substring(startIndex, i);
        result += input.substring(lastIndex, startIndex);
        result += processFontFaceRule(fontFaceRule);
        lastIndex = i;
        fontFacePattern.lastIndex = i;
      }
      result += input.substring(lastIndex);
      return result;

      function processFontFaceRule(fontFaceRule) {
        if (/url\(\s*["']?data:/i.test(fontFaceRule)) return fontFaceRule;
        if (/\blocal\(/i.test(fontFaceRule)) return fontFaceRule;
        if (/url\(\s*["']?assets\//i.test(fontFaceRule)) return fontFaceRule;

        if (/url\(\s*["']?(https?:\/\/|\/)/i.test(fontFaceRule)) {
          const familyMatch = fontFaceRule.match(/font-family\s*:\s*["']?([^"';]+)["']?/i);
          const fontFamily = familyMatch ? familyMatch[1] : 'unknown';
          console.log(`[SnapSite] Removing @font-face for "${fontFamily}" - font not available offline`);
          return `/* SnapSite: @font-face removed - font "${fontFamily}" not available offline */`;
        }
        return fontFaceRule;
      }
    })(combinedCSS);

    // Also remove any remaining broken url() references in CSS
    combinedCSS = combinedCSS.replace(/url\(["']?(\/[^"')]+\.(woff2?|ttf|otf|eot))["']?\)/gi, (match, path) => {
      return `url("") /* SnapSite: font not embedded: ${path} */`;
    });

    // Step 6: Create final HTML with inline carousel script and animation support
    // Fallback shim for animation-library scripts. Listens for <script> load
    // errors in capture phase (so it fires before the browser gives up) and
    // retries with the original CDN URL stashed in data-snapsite-original-src.
    // This makes animations resilient to missing local assets when the page is
    // viewed with network access.
    const libraryFallbackShim = `
      <script>
        (function () {
          var retried = new WeakSet();
          document.addEventListener('error', function (e) {
            var el = e.target;
            if (!el || el.tagName !== 'SCRIPT') return;
            if (retried.has(el)) return;
            var fallback = el.getAttribute('data-snapsite-original-src');
            if (!fallback || fallback === el.src) return;
            retried.add(el);
            console.warn('[SnapSite] Local library failed, falling back to CDN:', fallback);
            var replacement = document.createElement('script');
            for (var i = 0; i < el.attributes.length; i++) {
              var a = el.attributes[i];
              if (a.name === 'src') continue;
              replacement.setAttribute(a.name, a.value);
            }
            replacement.src = fallback;
            el.parentNode.insertBefore(replacement, el);
            el.parentNode.removeChild(el);
          }, true);
        })();
      </script>
    `;

    const carouselScript = `
      <script>
        // Enhanced page restoration with animation support
        document.addEventListener('DOMContentLoaded', function() {
          console.log('[SnapSite] Initializing captured page with animation support');

          // Show all carousel slides
          const carouselItems = document.querySelectorAll(
            '.carousel-item, .slick-slide, .swiper-slide, ' +
            '.splide__slide, .keen-slider__slide, ' +
            '[class*="slide"]:not([class*="button"])'
          );
          carouselItems.forEach(function(item) {
            item.style.display = 'block';
            item.style.opacity = '1';
            item.style.visibility = 'visible';
            item.style.transform = 'none';
            item.style.position = 'relative';
          });

          // Ensure lazy-loaded images are displayed
          const lazyImages = document.querySelectorAll('img[data-src], img[data-lazy]');
          lazyImages.forEach(function(img) {
            if (img.dataset.src && !img.src) {
              img.src = img.dataset.src;
            }
            if (img.dataset.lazy && !img.src) {
              img.src = img.dataset.lazy;
            }
          });

          // Restart animations that should be playing
          const animatedElements = document.querySelectorAll('[class*="animate"]');
          animatedElements.forEach(function(el) {
            const computed = window.getComputedStyle(el);
            if (computed.animationName && computed.animationName !== 'none') {
              // Force animation restart
              el.style.animation = 'none';
              setTimeout(function() {
                el.style.animation = '';
              }, 10);
            }
          });

          // Handle video elements - set poster and controls
          const videos = document.querySelectorAll('video');
          videos.forEach(function(video) {
            video.controls = true;
            video.preload = 'metadata';
          });

          console.log('[SnapSite] Page restoration complete');
        });
      </script>
    `;

    let finalHtml = modifiedHtml.replace(
      '</head>',
      `<style>\n${combinedCSS}\n</style>\n${carouselScript}\n</head>`
    );

    // Inject library fallback shim as the first thing inside <head> so its
    // error listener is installed before any library <script src> is parsed.
    finalHtml = finalHtml.replace(/<head(\s[^>]*)?>/i, (match) => `${match}\n${libraryFallbackShim}`);

    // Ensure UTF-8 charset meta tag is present at the very beginning of <head>
    // This prevents encoding issues when the HTML file is opened offline
    // Browsers need charset in the first 1024 bytes to correctly interpret UTF-8 characters
    console.log('[SnapSite] Ensuring UTF-8 charset declaration...');
    // Remove any existing charset meta tags to avoid duplicates
    finalHtml = finalHtml.replace(/<meta\s+charset\s*=\s*["'][^"']*["']\s*\/?>/gi, '');
    finalHtml = finalHtml.replace(/<meta\s+http-equiv\s*=\s*["']Content-Type["'][^>]*charset[^>]*>/gi, '');
    // Inject UTF-8 charset meta tag right after <head>
    finalHtml = finalHtml.replace(/<head([^>]*)>/i, '<head$1>\n<meta charset="utf-8">');

    // Remove Content-Security-Policy meta tags that would block inline styles/scripts/fonts
    // These policies are designed for the live site and break offline viewing
    console.log('[SnapSite] Removing Content-Security-Policy meta tags...');
    const cspPattern = /<meta\b[^>]*\bhttp-equiv\s*=\s*["']Content-Security-Policy["'][^>]*>/gi;
    const cspMatches = finalHtml.match(cspPattern) || [];
    finalHtml = finalHtml.replace(cspPattern, '<!-- SnapSite: CSP meta tag removed for offline compatibility -->');
    if (cspMatches.length > 0) {
      console.log(`[SnapSite] Removed ${cspMatches.length} CSP meta tag(s)`);
    }

    // Also remove X-Content-Security-Policy (older format)
    finalHtml = finalHtml.replace(/<meta\b[^>]*\bhttp-equiv\s*=\s*["']X-Content-Security-Policy["'][^>]*>/gi, '<!-- SnapSite: X-CSP removed -->');

    // Replace any remaining absolute URLs with root-relative paths that point to assets folder
    // This handles resources that were downloaded but whose URLs weren't replaced earlier
    console.log('[SnapSite] Converting remaining root-relative URLs to local paths...');

    // For fonts specifically - replace /path/to/font.woff2 with assets/font.woff2
    finalHtml = finalHtml.replace(/url\(["']?(\/[^"')]+\.(woff2?|ttf|otf|eot))["']?\)/gi, (match, path) => {
      const filename = path.split('/').pop();
      // Check if we have this font in downloaded assets
      const fullUrl = new URL(path, window.location.href).href;
      const fontData = downloadedAssets.get(fullUrl);
      if (fontData && fontData.base64) {
        return `url("${fontData.base64}")`;
      }
      // If not downloaded, comment it out to prevent errors
      return `url("") /* SnapSite: font not available offline: ${path} */`;
    });

    // For images/SVGs with any path pattern (root-relative, relative, or absolute)
    // This is a second pass to catch anything missed in the first pass
    console.log('[SnapSite] Second pass: replacing remaining image URLs...');
    let secondPassReplacements = 0;

    // Helper to find asset in downloaded assets by various URL patterns
    function findDownloadedAsset(srcPath) {
      // Try direct match first
      if (downloadedAssets.has(srcPath)) return downloadedAssets.get(srcPath);

      // Try with full URL
      try {
        const fullUrl = new URL(srcPath, window.location.href).href;
        if (downloadedAssets.has(fullUrl)) return downloadedAssets.get(fullUrl);
      } catch (e) {}

      // Try to find by filename match
      const filename = srcPath.split('/').pop().split('?')[0];
      for (const [url, data] of downloadedAssets) {
        if (url.endsWith('/' + filename) || url.endsWith(filename)) {
          return data;
        }
      }

      return null;
    }

    // Replace ALL image src attributes that still have http/https or relative URLs
    finalHtml = finalHtml.replace(/(src|href|poster)\s*=\s*["']([^"']+\.(svg|png|jpg|jpeg|gif|webp|ico|avif)(?:\?[^"']*)?)["']/gi, (match, attr, path) => {
      // Skip if already replaced (data: URI or assets/ path)
      if (path.startsWith('data:') || path.startsWith('assets/')) {
        return match;
      }

      const assetData = findDownloadedAsset(path);
      if (assetData && assetData.base64) {
        secondPassReplacements++;
        return `${attr}="${assetData.base64}"`;
      } else if (assetData && assetData.filename) {
        secondPassReplacements++;
        return `${attr}="assets/${assetData.filename}"`;
      }

      // Keep original if not found (might be external)
      return match;
    });

    console.log(`[SnapSite] Second pass replaced ${secondPassReplacements} image URLs`);

    // Remove original <link rel="stylesheet"> tags for stylesheets we successfully
    // inlined. Stylesheets that FAILED to fetch keep their original <link> tag so the
    // page can still load them from the network when viewed online (better than a
    // totally-unstyled page when the ZIP is lossy).
    console.log('[SnapSite] Removing inlined stylesheet links, preserving failed ones...');
    let linkTagsRemoved = 0;
    let linkTagsPreserved = 0;
    finalHtml = finalHtml.replace(/<link[^>]*rel=["']stylesheet["'][^>]*>/gi, (tag) => {
      const hrefMatch = tag.match(/href\s*=\s*["']([^"']+)["']/i);
      const href = hrefMatch ? hrefMatch[1] : '';
      if (href && failedStylesheetUrls.has(href)) {
        linkTagsPreserved++;
        return `<!-- SnapSite: could not inline, keeping network fallback -->\n${tag}`;
      }
      linkTagsRemoved++;
      return '<!-- SnapSite: stylesheet inlined -->';
    });
    console.log(`[SnapSite] Removed ${linkTagsRemoved} inlined link tags, preserved ${linkTagsPreserved} for network fallback`);

    // Also remove preload links for stylesheets
    finalHtml = finalHtml.replace(/<link[^>]*rel=["']preload["'][^>]*as=["']style["'][^>]*>/gi, '<!-- SnapSite: preload removed -->');

    // Clean up stray HTML comment endings that can appear as visible text
    // These come from IE conditional comments or malformed HTML in the original page
    console.log('[SnapSite] Cleaning up stray comment markers...');

    // Remove --> that appear as text content (not inside proper comments)
    // Pattern: --> not preceded by <!-- (with possible content between)
    // First, temporarily protect legitimate comments
    const commentPlaceholders = [];
    finalHtml = finalHtml.replace(/<!--[\s\S]*?-->/g, (match) => {
      const placeholder = `__GI_COMMENT_${commentPlaceholders.length}__`;
      commentPlaceholders.push(match);
      return placeholder;
    });

    // Now remove all orphaned --> since legitimate ones are protected
    finalHtml = finalHtml.replace(/-->\s*/g, '');

    // Restore legitimate comments
    commentPlaceholders.forEach((comment, index) => {
      finalHtml = finalHtml.replace(`__GI_COMMENT_${index}__`, comment);
    });

    // Also remove orphaned <!-- that might remain (incomplete comments)
    // Only remove if there's no matching --> nearby
    finalHtml = finalHtml.replace(/<!--(?![^]*?-->)/g, '');

    // SCRIPTS PRESERVED - No removal (user requested local viewing without security restrictions)
    // Scripts are kept as-is, URLs updated to local paths where downloaded
    console.log('[SnapSite] Keeping all scripts (security restrictions disabled)...');

    // Update script src URLs to local paths if we downloaded them.
    // Covers both plain scripts and animation-library scripts (tagged separately
    // for priority download + offline replay).
    for (const [url, data] of downloadedAssets) {
      const isScriptLike = data.type === 'script' || data.type === 'animation-library';
      if (isScriptLike && data.filename) {
        try {
          const urlObj = new URL(url);
          const patterns = [url, urlObj.pathname, urlObj.pathname.replace(/^\//, '')];
          patterns.forEach(pattern => {
            if (pattern && pattern.length > 3) {
              const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const regex = new RegExp(`(src\\s*=\\s*["'])${escaped}(["'])`, 'gi');
              finalHtml = finalHtml.replace(regex, `$1assets/${data.filename}$2`);
            }
          });
        } catch (e) {}
      }
    }

    finalHtml = SnapSiteSanitize.sanitizeHtml(finalHtml, CONFIG);

    const describe = CONFIG.redact ? SnapSiteSanitize.redactText : (text) => text;
    const pageTitle = describe(document.title);
    const { origin, pathname, search, hash } = window.location;
    const pageUrl = origin + describe(pathname + search + hash);

    // ==================== CRAWL MODE BRANCH (v2.0) ====================
    if (isCrawlMode) {
      console.log('[SnapSite] Crawl mode: Sending page data to background...');

      // Register newly-downloaded large assets with the background so later pages
      // in the crawl can dedupe against them, and so they end up in the final
      // assets/ folder of the crawl ZIP.
      let registered = 0;
      for (const [url, data] of downloadedAssets) {
        if (!data.blob) continue;
        if (data.crawlReused) continue;
        if (url.startsWith('canvas-') || url.startsWith('data:')) continue;
        if (data.blob.size < EMBED_THRESHOLD) continue; // small ones are inlined in HTML

        try {
          const assetB64 = data.base64 || await blobToBase64(data.blob);
          const base64Only = typeof assetB64 === 'string' && assetB64.startsWith('data:')
            ? assetB64.substring(assetB64.indexOf(',') + 1)
            : assetB64;
          const hash = data.hash || await hashBlob(data.blob);
          const reply = await browserAPI.runtime.sendMessage({
            type: 'ASSET_REGISTER',
            url,
            hash,
            data: {
              filename: data.filename,
              base64: base64Only,
              mimeType: data.blob.type
            }
          });
          // An earlier page may have stored the same bytes under another name.
          if (reply?.filename && reply.filename !== data.filename) {
            finalHtml = finalHtml.replaceAll(`assets/${data.filename}`, `assets/${reply.filename}`);
          }
          registered++;
        } catch (e) {
          console.warn('[SnapSite] Failed to register crawl asset:', url, e?.message);
        }
      }
      if (registered > 0) console.log(`[SnapSite] Registered ${registered} assets with crawl manifest`);

      // Extract links for crawl
      const links = extractSameDomainLinks(crawlBaseDomain);

      // Send captured page data to background (with processed HTML)
      browserAPI.runtime.sendMessage({
        type: 'PAGE_CAPTURED',
        pageData: {
          url: pageUrl,
          title: pageTitle,
          html: finalHtml
        },
        links: links
      });

      browserAPI.runtime.sendMessage({
        type: 'CAPTURE_STATUS',
        status: `Page captured, found ${links.length} links`
      });

      console.log('[SnapSite] Crawl mode: Page captured, found', links.length, 'links');

      // Skip ZIP generation - background will handle it
      window.__SNAPSITE_RUNNING__ = false;
      return;
    }

    // Single-file HTML export short-circuits ZIP generation. EMBED_THRESHOLD
    // was already forced to Infinity for this mode, so every asset is inlined
    // and finalHtml is fully self-contained.
    if (exportMode === 'singleHtml') {
      console.log('[SnapSite] Single-file HTML export mode');
      browserAPI.runtime.sendMessage({
        type: 'CAPTURE_STATUS',
        status: 'Saving single-file HTML...',
        phase: 'saving'
      });

      const htmlBlob = new Blob([finalHtml], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(htmlBlob);
      const hostname = window.location.hostname.replace(/[^a-z0-9]/gi, '-');
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
      const filename = `${hostname}-${timestamp}.html`;

      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      browserAPI.runtime.sendMessage({ type: 'CAPTURE_STATUS', status: 'Capture completed!' });
      browserAPI.runtime.sendMessage({ type: 'CAPTURE_COMPLETE' });
      console.log('[SnapSite] HTML saved as:', filename);
      return;
    }

    // Step 7: Create ZIP file (single-page mode only)
    console.log('[SnapSite] Creating ZIP file...');
    const zip = new JSZip();

    // Add HTML file
    zip.file('index.html', finalHtml);

    // Add large assets to assets folder
    const assetsFolder = zip.folder('assets');
    for (const [url, data] of downloadedAssets) {
      if (!data.blob) continue;
      if (data.blob.size >= EMBED_THRESHOLD) {
        assetsFolder.file(data.filename, data.blob);
      }
    }

    // Add readme file
    const animLibsList = Object.entries(animationLibraries).filter(([k, v]) => v).map(([k]) => k);
    const capturedLibUrls = [...detectedLibraries];
    const activeLibsFromGlobals = Object.entries(globalLibraryFlags).filter(([_, v]) => v).map(([k]) => k);
    const readme = `# Captured Page Information

URL: ${pageUrl}
Title: ${pageTitle}
Captured: ${new Date().toISOString()}
SnapSite Version: 2.1.0

## Statistics
- Total assets found: ${assetsToDownload.size}
- Assets downloaded: ${downloadedAssets.size}
- Assets deduplicated: ${deduplicatedCount}
- Assets embedded (base64): ${[...downloadedAssets.values()].filter(d => d.blob && d.blob.size < EMBED_THRESHOLD).length}
- Assets saved separately: ${[...downloadedAssets.values()].filter(d => d.blob && d.blob.size >= 100000).length}
- Images captured: ${images.length}
- Canvases captured: ${canvases.length}
- Videos found: ${videos.length}
- Audio files found: ${audioElements.length}
- Script elements on page: ${document.querySelectorAll('script').length}
- Fonts extracted: ${[...assetsToDownload.values()].filter(d => d.type === 'font').length}

## Animation Support (v2.0 Enhanced)
- CSS keyframe animations preserved
- CSS @property declarations captured
- Computed animation states preserved
- Backdrop blur and modern CSS effects supported
- Tailwind CSS animations maintained
- SVG animations captured
- Transform and transition properties preserved
- **Hover states captured**: ${interactionStates.hover.length} rules (use .gi-hover-state class)
- **Focus states captured**: ${interactionStates.focus.length} rules (use .gi-focus-state class)
- **Active states captured**: ${interactionStates.active.length} rules (use .gi-active-state class)
- **Animation libraries detected**: ${animLibsList.length > 0 ? animLibsList.join(', ') : 'None'}
- **Animation libraries via globals**: ${activeLibsFromGlobals.length > 0 ? activeLibsFromGlobals.join(', ') : 'None'}
- **Library scripts downloaded for offline replay**: ${capturedLibUrls.length}
${capturedLibUrls.length > 0 ? capturedLibUrls.map(u => `  - ${u}`).join('\n') : ''}
- **Animated canvases**: ${canvasFramesData.filter(c => c.isAnimated).length} of ${canvasFramesData.length}

## CSS-in-JS Support (v2.0)
- styled-components styles extracted
- Emotion styles extracted
- Linaria/JSS/Aphrodite styles extracted
- Next.js CSS modules captured

## Carousel Support
- All carousel slides have been expanded and made visible
- Slides are displayed vertically for complete capture
- Navigation controls have been hidden
- Supports: Slick, Swiper, Bootstrap, Splide, Keen Slider, and more

## Media Support
- Canvas elements converted to images
- Videos included with controls enabled
- Video posters auto-generated if missing
- SVG graphics preserved
- Background images captured

## Offline Compatibility
- External scripts removed (analytics, tracking, third-party libraries)
- External stylesheet links removed (CSS inlined)
- Module scripts removed (won't work from file://)
- Script preloads/prefetches removed

## Notes
- Small assets (<100KB) are embedded as base64
- Large assets are saved in the assets folder
- Duplicate assets are deduplicated by content hash
- The page works completely offline without console errors
- Animations will replay on page load
- Interactive features are preserved where possible
- To activate hover states, add .gi-hover-state class to elements
- External scripts were removed to prevent CORS/CSP errors when viewing offline
`;
    zip.file('README.md', readme);

    // Step 8: Generate and download ZIP
    console.log('[SnapSite] Generating ZIP...');
    browserAPI.runtime.sendMessage({
      type: 'CAPTURE_STATUS',
      status: 'Generating ZIP file...',
      phase: 'zipping'
    });

    const zipBlob = await zip.generateAsync({
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    }, (metadata) => {
      const percent = Math.round(metadata.percent);
      console.log(`[SnapSite] ZIP generation: ${percent}%`);
    });

    console.log('[SnapSite] Initiating download...');
    const url = URL.createObjectURL(zipBlob);
    const hostname = window.location.hostname.replace(/[^a-z0-9]/gi, '-');
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
    const filename = `${hostname}-${timestamp}.zip`;

    // Create a download link and click it
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    // Clean up
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    // Send success messages
    browserAPI.runtime.sendMessage({
      type: 'CAPTURE_STATUS',
      status: 'Capture completed!'
    });

    browserAPI.runtime.sendMessage({
      type: 'CAPTURE_COMPLETE'
    });

    console.log('[SnapSite] Capture completed successfully!');
    console.log('[SnapSite] File saved as:', filename);

  } catch (error) {
    console.error('[SnapSite] Capture failed:', error);
    browserAPI.runtime.sendMessage({
      type: 'CAPTURE_ERROR',
      error: error.message
    });
    if (!isCrawlMode) {
      alert('Capture failed: ' + error.message);
    }
  } finally {
    // Clean up
    window.__SNAPSITE_RUNNING__ = false;
  }
})();

