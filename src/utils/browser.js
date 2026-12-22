const puppeteer = require("puppeteer");

let browserInstance = null;
let browserLaunchPromise = null;

// Simple Semaphore / Concurrency Limiter
let activePages = 0;
const MAX_CONCURRENT_PAGES = Number(process.env.MAX_CONCURRENT_PAGES || 2);
const queue = [];

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function acquireSlot() {
  if (activePages < MAX_CONCURRENT_PAGES) {
    activePages += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    queue.push(resolve);
  });
}

function releaseSlot() {
  activePages = Math.max(0, activePages - 1);
  if (queue.length > 0 && activePages < MAX_CONCURRENT_PAGES) {
    activePages += 1;
    const next = queue.shift();
    next();
  }
}

function buildLaunchOptions() {
  const args = [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--disable-accelerated-2d-canvas",
    "--disable-gpu",
    "--no-zygote",
    "--disable-background-networking",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-breakpad",
    "--disable-component-extensions-with-background-pages",
    "--disable-extensions",
    "--disable-features=TranslateUI,BlinkGenPropertyTrees",
    "--disable-ipc-flooding-protection",
    "--disable-renderer-backgrounding",
    "--metrics-recording-only",
  ];

  if (String(process.env.PUPPETEER_SINGLE_PROCESS).toLowerCase() === "true") {
    args.push("--single-process");
  }

  const options = {
    headless: true,
    args,
  };

  const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_EXECUTABLE_PATH;
  if (executablePath) {
    options.executablePath = executablePath;
  }

  return options;
}

async function getBrowser() {
  if (browserInstance) {
    try {
      await browserInstance.version();
      return browserInstance;
    } catch (_err) {
      console.log("Browser instance dead, relaunching...");
      browserInstance = null;
    }
  }

  // Mutex to prevent duplicate Chromium launches on concurrent cold starts
  if (!browserLaunchPromise) {
    browserLaunchPromise = puppeteer
      .launch(buildLaunchOptions())
      .then((instance) => {
        browserInstance = instance;
        instance.on("disconnected", () => {
          if (browserInstance === instance) {
            browserInstance = null;
          }
        });
        return instance;
      })
      .finally(() => {
        browserLaunchPromise = null;
      });
  }

  return browserLaunchPromise;
}

async function withPage(taskFn, options = {}) {
  await acquireSlot();
  let page = null;
  try {
    const browser = await getBrowser();
    page = await browser.newPage();

    await page.setUserAgent(options.userAgent || DEFAULT_USER_AGENT);

    if (options.blockHeavyResources === true) {
      await page.setRequestInterception(true);
      page.on("request", (req) => {
        const type = req.resourceType();
        if (type === "image" || type === "stylesheet" || type === "font" || type === "media") {
          req.abort();
        } else {
          req.continue();
        }
      });
    }

    return await taskFn(page);
  } finally {
    if (page) {
      await page.evaluate(() => window.stop()).catch(() => {});
      await page.close({ runBeforeUnload: false }).catch((err) => {
        console.error("Error closing page in withPage:", err.message);
      });
    }
    releaseSlot();
  }
}

async function fetchPageContent(url) {
  return withPage(
    async (page) => {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 });
      return page.content();
    },
    { blockHeavyResources: true }
  );
}

async function scrapeWithPage(url, scraperFn) {
  return withPage(
    async (page) => {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 });
      return page.evaluate(scraperFn);
    },
    { blockHeavyResources: true }
  );
}

function getBrowserStats() {
  return {
    active: Boolean(browserInstance),
    activePages,
    queuedPages: queue.length,
    maxConcurrentPages: MAX_CONCURRENT_PAGES,
  };
}

async function cleanup() {
  if (!browserInstance) {
    return;
  }

  const instance = browserInstance;
  browserInstance = null;
  console.log("Shutting down global browser instance...");

  try {
    const pages = await instance.pages();
    await Promise.all(pages.map((p) => p.close({ runBeforeUnload: false }).catch(() => {})));
    await instance.close();
  } catch (err) {
    console.error("Error closing browser instance on exit:", err);
    if (instance.process()) {
      try {
        instance.process().kill("SIGKILL");
      } catch (_killErr) {
        // ignore
      }
    }
  }
}

process.on("exit", () => {
  if (browserInstance && browserInstance.process()) {
    try {
      browserInstance.process().kill("SIGKILL");
    } catch (_e) {
      // ignore
    }
  }
});

module.exports = {
  getBrowser,
  withPage,
  fetchPageContent,
  scrapeWithPage,
  cleanup,
  getBrowserStats,
};
