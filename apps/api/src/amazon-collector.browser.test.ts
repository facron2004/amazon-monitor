import { afterEach, describe, expect, it, vi } from "vitest";
import type { KeywordMonitor } from "@amazon-monitor/shared";
import { chromium, type Page } from "playwright";
import { setDeliveryZipCode } from "./amazon/delivery-location.js";
import { probeBestSellerCards } from "./amazon/parsers/bestseller-card-parser.js";
import {
  SEARCH_CARD_SELECTOR,
  buildBestSellerPageUrl,
  buildSearchUrl,
  extractBestSellerCards,
  extractProductDetailRanks,
  extractSearchCards,
  extractSearchCardsWithScroll,
  extractSearchResultMeta,
  extractStorePageBrand,
  isOptionalBestSellerPageEnd,
  isRetryableAmazonNetworkError,
  runLimitedConcurrency
} from "./amazon-collector.js";

describe("amazon collector concurrency", () => {
  it("runs detail work with a bounded concurrency limit and preserves order", async () => {
    let active = 0;
    let maxActive = 0;
    const starts: number[] = [];

    const results = await runLimitedConcurrency([1, 2, 3, 4, 5], 2, async (value) => {
      active += 1;
      starts.push(value);
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return value * 10;
    });

    expect(results).toEqual([10, 20, 30, 40, 50]);
    expect(maxActive).toBe(2);
    expect(starts.slice(0, 2)).toEqual([1, 2]);
  });
});

describe("amazon search url", () => {
  it("waits for every card shape that the parser can extract", () => {
    expect(SEARCH_CARD_SELECTOR).toContain('[data-component-type="s-search-result"][data-asin]');
    expect(SEARCH_CARD_SELECTOR).toContain('[data-testid="product-card"]');
    expect(SEARCH_CARD_SELECTOR).toContain(".s-result-item[data-asin]");
    expect(SEARCH_CARD_SELECTOR).toContain('[data-asin]:not([data-asin=""])');
  });

  it("does not include a language query parameter by default because Amazon can return Sorry pages for some keywords", () => {
    const keyword: KeywordMonitor = {
      id: 1,
      keyword: "ice maker",
      marketplace: "amazon.com",
      zipCode: "97201",
      language: "en_US",
      categoryTag: null,
      crawlPages: 1,
      status: "enabled",
      createdAt: "2026-05-19T00:00:00.000Z",
      updatedAt: "2026-05-19T00:00:00.000Z",
      lastCollectedAt: null,
      todayStatus: "pending"
    };

    const url = buildSearchUrl(keyword, 1);

    expect(url).toBe("https://www.amazon.com/s?k=ice+maker&page=1");
  });
});

describe("amazon best seller url", () => {
  it("keeps page 1 clean and adds pg for subsequent Best Sellers pages", () => {
    const base = "https://www.amazon.com/Best-Sellers-Home-Kitchen-Ice-Makers/zgbs/home-garden/2399939011?ref_=zg_bs_nav";

    expect(buildBestSellerPageUrl(base, 1)).toBe(
      "https://www.amazon.com/Best-Sellers-Home-Kitchen-Ice-Makers/zgbs/home-garden/2399939011?ref_=zg_bs_nav"
    );
    expect(buildBestSellerPageUrl(base, 2)).toBe(
      "https://www.amazon.com/Best-Sellers-Home-Kitchen-Ice-Makers/zgbs/home-garden/2399939011?ref_=zg_bs_nav&pg=2"
    );
  });
});

describe("amazon collector parsers", () => {
  it("counts unique eligible Best Sellers ranks before reading commercial fields", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <div data-testid="product-card" data-asin="B0SEEN0001"><span class="zg-bdg-text">#1</span></div>
        <div data-testid="product-card" data-asin="B0SEEN0001"><span class="zg-bdg-text">#2</span></div>
        <div data-testid="product-card"><a href="/dp/B0ELIG0001">Fixture product</a></div>
        <div data-testid="product-card" data-asin="B0ELIG0002">
          <div>#4</div>
          <span class="a-price"><span class="a-offscreen">$50.99</span></span>
        </div>
        <div data-testid="product-card" data-asin="B0LATER001"><span class="zg-bdg-text">#9</span></div>
      `);
      const input = {
        categoryName: "Fixture",
        categoryUrl: "https://www.amazon.com/zgbs",
        probe: { topN: 4, seenAsins: ["B0SEEN0001"], expectedOnPage: 3, stopOnStable: false, finalPass: false }
      };
      const counts = { inRange: 3, unseen: 2 };
      expect(await page.evaluate(probeBestSellerCards, input)).toEqual(counts);

      await page.locator(".a-offscreen").evaluate((element) => { element.textContent = "$45.99"; });
      expect(await page.evaluate(probeBestSellerCards, {
        ...input,
        probe: { ...input.probe, previousCounts: counts }
      })).toMatchObject([
        { asin: "B0ELIG0001", rank: 3 },
        { asin: "B0ELIG0002", rank: 4, currentPrice: 45.99 }
      ]);
    } finally {
      await browser.close();
    }
  });

  it("preserves Best Sellers decimals when the visible price uses separate cents", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <div id="gridItemRoot" data-asin="B0BEST0001">
          <span class="zg-bdg-text">#1</span>
          <span class="_cDEzb_p13n-sc-price_3mJ9Z">
            <span class="a-price-symbol">$</span>
            <span class="a-price-whole">60<span class="a-price-decimal" hidden>.</span></span>
            <span class="a-price-fraction">17</span>
          </span>
        </div>
        <div id="gridItemRoot" data-asin="B0BEST0002">
          <span class="zg-bdg-text">#2</span>
          <span class="a-price a-text-price"><span class="a-offscreen">$89.99</span></span>
          <span class="a-price">
            <span class="a-price-symbol">$</span>
            <span class="a-price-whole">72</span>
            <span class="a-price-fraction">26</span>
          </span>
        </div>
        <div id="gridItemRoot" data-asin="B0BEST0003">
          <span class="zg-bdg-text">#3</span>
          <span class="p13n-sc-price">$6,017</span>
        </div>
      `);

      const products = await page.evaluate(extractBestSellerCards, {
        categoryName: "Ice Makers",
        categoryUrl: "https://www.amazon.com/Best-Sellers-Appliances-Ice-Makers/zgbs/appliances/2399939011"
      });

      expect(products.map(({ currentPrice, originalPrice, currency }) => ({ currentPrice, originalPrice, currency }))).toEqual([
        { currentPrice: 60.17, originalPrice: null, currency: "$" },
        { currentPrice: 72.26, originalPrice: 89.99, currency: "$" },
        { currentPrice: 6017, originalPrice: null, currency: "$" }
      ]);
    } finally {
      await browser.close();
    }
  });

  it("extracts review counts from modern Best Sellers and search card markup", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <section>
          <div id="gridItemRoot" data-asin="B0BEST0001">
            <div class="zg-bdg-text">#1</div>
            <a href="/dp/B0BEST0001"><img src="https://example.com/best-1.jpg" alt="Acme Nugget Ice Maker"></a>
            <a href="/dp/B0BEST0001"><span class="_cDEzb_p13n-sc-css-line-clamp-4_2q2cc">Acme Nugget Ice Maker</span></a>
            <i class="a-icon-star-small"><span class="a-icon-alt">4.6 out of 5 stars</span></i>
            <a href="/product-reviews/B0BEST0001"><span class="a-size-small" aria-label="12,221 ratings">12,221</span></a>
            <span class="a-price"><span class="a-offscreen">$89.99</span></span>
            <span class="s-coupon-unclipped">Save $20.02</span>
            <span class="s-coupon-unclipped">with coupon</span>
            <span class="a-badge-text">Prime
Big Deal Days</span>
          </div>
          <div id="gridItemRoot" data-asin="B0BEST0002">
            <div class="zg-bdg-text">#2</div>
            <a href="/dp/B0BEST0002"><img src="https://example.com/best-2.jpg" alt="DUMOS Bullet Ice Maker"></a>
            <a href="/dp/B0BEST0002"><span class="_cDEzb_p13n-sc-css-line-clamp-4_2q2cc">DUMOS Bullet Ice Maker</span></a>
            <i class="a-icon-star-small"><span class="a-icon-alt">4.5 out of 5 stars</span></i>
            <span>44</span>
            <span class="a-price"><span class="a-offscreen">$49.98</span></span>
          </div>
        </section>
      `);

      const bestSellerProducts = await page.evaluate(extractBestSellerCards, {
        categoryName: "Ice Makers",
        categoryUrl: "https://www.amazon.com/Best-Sellers-Appliances-Ice-Makers/zgbs/appliances/2399939011"
      });
      expect(bestSellerProducts.map((product) => product.reviewCount)).toEqual([12221, null]);
      expect(bestSellerProducts[0]).toMatchObject({
        couponText: "Save $20.02 with coupon",
        dealBadge: "Prime Big Deal Days"
      });

      await page.setContent(`
        <div data-component-type="s-search-result" data-asin="B0SEARCH001">
          <h2><a href="/dp/B0SEARCH001"><span>Acme Countertop Ice Maker</span></a></h2>
          <img class="s-image" src="https://example.com/search-1.jpg">
          <i class="a-icon-star"><span class="a-icon-alt">4.4 out of 5 stars</span></i>
          <a href="/product-reviews/B0SEARCH001"><span aria-label="3,169 ratings">3,169</span></a>
          <span class="a-price"><span class="a-offscreen">$59.48</span></span>
          <span class="s-coupon-unclipped">Apply 10% coupon</span>
          <span class="a-badge-text">PrimeDay Deal</span>
        </div>
        <div data-component-type="s-search-result" data-asin="B0SEARCH002">
          <h2><a href="/dp/B0SEARCH002"><span>Badge Number Trap Ice Maker</span></a></h2>
          <img class="s-image" src="https://example.com/search-2.jpg">
          <i class="a-icon-star"><span class="a-icon-alt">4.1 out of 5 stars</span></i>
          <span>58</span>
          <span class="a-price"><span class="a-offscreen">$69.99</span></span>
        </div>
        <div data-component-type="s-search-result" data-asin="B0SEARCH003">
          <h2><a href="/dp/B0SEARCH003"><span>Plain Review Link Number Trap Ice Maker</span></a></h2>
          <img class="s-image" src="https://example.com/search-3.jpg">
          <i class="a-icon-star"><span class="a-icon-alt">4.2 out of 5 stars</span></i>
          <a href="/product-reviews/B0SEARCH003"><span>9,876</span></a>
          <span class="a-price"><span class="a-offscreen">$79.99</span></span>
        </div>
      `);

      const searchProducts = await page.evaluate(extractSearchCards);
      expect(searchProducts[0]).toMatchObject({
        asin: "B0SEARCH001",
        reviewCount: 3169,
        rating: 4.4,
        couponText: "Apply 10% coupon",
        dealBadge: "PrimeDay Deal"
      });
      expect(searchProducts[1]).toMatchObject({
        asin: "B0SEARCH002",
        reviewCount: null,
        couponText: null,
        dealBadge: null
      });
      expect(searchProducts[2]).toMatchObject({
        asin: "B0SEARCH003",
        reviewCount: null
      });

      await page.setContent(`
        <span id="productTitle">ORFLROA Nugget Ice Maker</span>
        <div id="corePriceDisplay_desktop_feature_div">
          <span class="a-price"><span class="a-offscreen">$259.98</span></span>
          <span class="basisPrice"><span class="a-offscreen">$319.99</span></span>
        </div>
        <a id="bylineInfo" href="https://www.amazon.com/stores/ORFLROA/page/abc">Visit the ORFLROA Store</a>
        <table id="productOverview_feature_div">
          <tr><td>Brand</td><td>ORFLROA</td></tr>
        </table>
        <div id="averageCustomerReviews">
          <span id="acrPopover" title="4.7 out of 5 stars"><span class="a-icon-alt">4.7 out of 5 stars</span></span>
          <span id="acrCustomerReviewText">12,345 ratings</span>
        </div>
        <div id="couponFeatureDiv">Save $30 with coupon Details</div>
        <div id="dealBadge_feature_div"><span class="a-badge-text">Prime-Day Deal</span></div>
        <div id="acBadge_feature_div"><span class="ac-badge-rectangle">Amazon's Choice</span></div>
        <div id="socialProofingAsinFaceout_feature_div">1K+ bought in past month</div>
        <div id="merchant-info">Sold by Acme Store and Fulfilled by Amazon.</div>
        <div id="availability"><span class="a-color-success">In Stock</span></div>
        <div id="histogramTable">
          <div role="row" aria-label="5 stars represent 70% of rating"><span>5 star</span><span>70%</span></div>
          <div role="row" aria-label="4 stars represent 20% of rating"><span>4 star</span><span>20%</span></div>
          <div role="row" aria-label="3 stars represent 5% of rating"><span>3 star</span><span>5%</span></div>
          <div role="row" aria-label="2 stars represent 3% of rating"><span>2 star</span><span>3%</span></div>
          <div role="row" aria-label="1 star represent 2% of rating"><span>1 star</span><span>2%</span></div>
        </div>
        <ul>
          <li id="SalesRank">Best Sellers Rank #1,234 in Appliances (See Top 100 in Appliances) #12 in Ice Makers</li>
        </ul>
      `);
      const detail = await page.evaluate(extractProductDetailRanks);
      expect(detail).toMatchObject({
        title: "ORFLROA Nugget Ice Maker",
        brand: "ORFLROA",
        storeUrl: "https://www.amazon.com/stores/ORFLROA/page/abc",
        couponText: "Save $30 with coupon",
        currentPrice: 259.98,
        originalPrice: 319.99,
        currency: "$",
        rating: 4.7,
        reviewCount: 12345,
        iceType: "nugget",
        bsrRank: 12,
        bsrCategory: "Ice Makers",
        dealBadge: "Prime-Day Deal",
        cardBadge: "Amazon's Choice",
        boughtInPastMonth: 1000,
        sellerText: "Sold by Acme Store and Fulfilled by Amazon.",
        availabilityText: "In Stock",
        ratingDistribution: { fiveStar: 70, fourStar: 20, threeStar: 5, twoStar: 3, oneStar: 2 }
      });

      await page.setContent(`
        <span id="productTitle">Tabular Buy Box Ice Maker</span>
        <div id="averageCustomerReviews">
          <span id="acrPopover" title="4.4 out of 5 stars"></span>
          <span id="acrCustomerReviewText">210 ratings</span>
        </div>
        <div id="tabular-buybox">
          <div class="tabular-buybox-container"><span>Ships from</span><span>Amazon</span></div>
          <div class="tabular-buybox-container"><span>Sold by</span><span>AcmeStore</span></div>
        </div>
        <div id="availability">Only 3 left in stock - order soon.</div>
      `);
      const tabularBuyBox = await page.evaluate(extractProductDetailRanks);
      expect(tabularBuyBox.sellerText).toContain("Sold by");
      expect(tabularBuyBox.sellerText).toContain("AcmeStore");
      expect(tabularBuyBox.availabilityText).toBe("Only 3 left in stock - order soon.");

      await page.setContent(`
        <span id="productTitle">Partial Histogram Ice Maker</span>
        <div id="histogramTable">
          <div role="row"><span>5 star</span><span>90%</span></div>
          <div role="row"><span>4 star</span><span>10%</span></div>
        </div>
      `);
      // Fewer than three levels read as "not observed" rather than an all-zero mix.
      expect((await page.evaluate(extractProductDetailRanks)).ratingDistribution).toBeNull();

      await page.setContent(`
        <span id="productTitle">Best Seller Ice Ball Maker</span>
        <div id="zeitgeistBadge_feature_div"><a class="badge-link">#1 Best Seller in Ice Makers</a></div>
        <div id="averageCustomerReviews">
          <span id="acrCustomerReviewText">88 ratings</span>
        </div>
        <ul><li id="SalesRank">Best Sellers Rank #7 in Ice Makers</li></ul>
      `);
      expect(await page.evaluate(extractProductDetailRanks)).toMatchObject({
        cardBadge: "Best Seller",
        boughtInPastMonth: null
      });

      await page.setContent(`
        <span id="productTitle">Clear Ice Maker</span>
        <div id="averageCustomerReviews">
          <span id="acrPopover" title="4.2 out of 5 stars"></span>
          <span id="acrCustomerReviewText">41 ratings</span>
        </div>
        <div id="priceblock_dealprice"><span class="a-offscreen">$129.99</span></div>
        <ul>
          <li id="SalesRank">Best Sellers Rank #41 in Ice Makers</li>
        </ul>
      `);
      const detailWithoutPromo = await page.evaluate(extractProductDetailRanks);
      expect(detailWithoutPromo).toMatchObject({
        couponText: null,
        dealBadge: null,
        rating: 4.2,
        reviewCount: 41,
        iceType: "clear"
      });

      await page.setContent(`
        <div id="centerCol">
          <div id="averageCustomerReviews">
            <span id="acrCustomerReviewText">25 ratings</span>
          </div>
          <div id="corePriceDisplay_desktop_feature_div"><span class="a-offscreen">$199.99</span></div>
          <ul>
            <li id="SalesRank">Best Sellers Rank #10 in Ice Makers</li>
          </ul>
        </div>
        <div id="sp_detail2_B0RELATED_couponBadge">Save $70.00 with coupon</div>
        <div id="sp_detail_thematic-top_brands_B0RELATED_dealsXbadge-badge">Limited time deal</div>
      `);
      const detailWithRelatedPromos = await page.evaluate(extractProductDetailRanks);
      expect(detailWithRelatedPromos).toMatchObject({
        couponText: null,
        dealBadge: null,
        reviewCount: 25
      });

      await page.setContent(`
        <span id="productTitle">Portable Ice Maker Countertop, 26Lbs Per Day, 9 Cubes Ready in 6 Mins</span>
        <div id="feature-bullets">
          <ul>
            <li>Portable countertop design for home and office.</li>
            <li>Produces 9 ice cubes in 6 mins.</li>
          </ul>
        </div>
        <div id="averageCustomerReviews">
          <span id="acrPopover" title="4.5 out of 5 stars"></span>
          <span id="acrCustomerReviewText">514 ratings</span>
        </div>
        <ul>
          <li id="SalesRank">Best Sellers Rank #47 in Ice Makers</li>
        </ul>
      `);
      const detailWithBulletHeuristic = await page.evaluate(extractProductDetailRanks);
      expect(detailWithBulletHeuristic).toMatchObject({
        iceType: "bullet",
        rating: 4.5,
        reviewCount: 514
      });

      await page.setContent(`
        <span id="productTitle">Silonn Nugget Ice Maker Countertop</span>
        <div data-state="{&quot;averageCustomerReviews&quot;:{&quot;reviewCount&quot;:4660,&quot;displayString&quot;:&quot;4.4 out of 5 stars&quot;,&quot;value&quot;:4.4}}"></div>
        <ul>
          <li id="SalesRank">Best Sellers Rank #78 in Ice Makers</li>
        </ul>
      `);
      const detailWithEmbeddedReviews = await page.evaluate(extractProductDetailRanks);
      expect(detailWithEmbeddedReviews).toMatchObject({
        rating: 4.4,
        reviewCount: 4660,
        iceType: "nugget"
      });

      await page.setContent(`
        <span id="acrPopover" title="4.7 out of 5 stars"></span>
        <div data-state="{&quot;averageCustomerReviews&quot;:{&quot;reviewCount&quot;:4660,&quot;value&quot;:4.4}}"></div>
      `);
      expect(await page.evaluate(extractProductDetailRanks)).toMatchObject({
        rating: 4.7,
        reviewCount: 4660
      });

      await page.setContent(`
        <html>
          <head>
            <title>Antarctic Star Storefront - Amazon.com</title>
            <meta property="og:site_name" content="Antarctic Star" />
          </head>
          <body>
            <header>
              <h1>Nugget Ice Makers Storefront</h1>
            </header>
          </body>
        </html>
      `);
      const storeBrand = await page.evaluate(extractStorePageBrand);
      expect(storeBrand).toBe("Antarctic Star");
    } finally {
      await browser.close();
    }
  }, 30000);
});

describe("amazon delivery ZIP", () => {
  it.each([
    { mode: "confirmed", expectedNavigations: 2, expectedProbes: 0 },
    { mode: "committed", expectedNavigations: 2, expectedProbes: 1 },
    { mode: "optimistic", expectedNavigations: 3, expectedProbes: 1 },
    { mode: "invalid", expectedNavigations: 3, expectedProbes: 1 }
  ])("verifies a $mode update using the saved delivery ZIP", async ({ mode, expectedNavigations, expectedProbes }) => {
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ serviceWorkers: "block" });
      const homeUrl = "https://www.amazon.com/";
      const navigations: Page[] = [];
      await context.route("**/*", (route) => {
        if (route.request().url() !== homeUrl) return route.abort();
        navigations.push(route.request().frame().page());
        return route.fulfill({
          contentType: "text/html",
          body: `
            <button id="nav-global-location-popover-link">Deliver to</button>
            <section id="editor" hidden>
              <input name="glowZipcode">
              <input type="button" aria-labelledby="GLUXZipUpdate-announce" value="Apply" hidden>
            </section>
            <input type="button" id="GLUXConfirmClose" value="Confirm" hidden>
            <script>
              const mode = "${mode}";
              const locationButton = document.getElementById("nav-global-location-popover-link");
              const editor = document.getElementById("editor");
              const zipInput = editor.querySelector('input[name="glowZipcode"]');
              const apply = editor.querySelector('input[value="Apply"]');
              const confirm = document.getElementById("GLUXConfirmClose");
              const savedZip = document.cookie.match(/(?:^|; )fixture_zip=([0-9]+)/)?.[1];
              const saveZip = zip => { document.cookie = "fixture_zip=" + zip + "; Path=/; Secure"; };
              if (savedZip) locationButton.textContent = "Deliver to " + savedZip;
              locationButton.addEventListener("click", () => setTimeout(() => { editor.hidden = false; }, 1050));
              zipInput.addEventListener("input", () => setTimeout(() => { apply.hidden = false; }, 650));
              apply.addEventListener("click", () => {
                if (mode === "confirmed") {
                  setTimeout(() => { confirm.hidden = false; }, 1800);
                  return;
                }
                editor.hidden = true;
                locationButton.textContent = "Deliver to " + zipInput.value;
                if (mode === "optimistic") {
                  setTimeout(() => { confirm.hidden = false; }, 2200);
                  return;
                }
                saveZip(mode === "invalid" ? "99999" : zipInput.value);
              });
              confirm.addEventListener("click", () => saveZip(zipInput.value));
            </script>`
        });
      });
      const page = await context.newPage();
      if (mode === "invalid") {
        await expect(setDeliveryZipCode(page, "amazon.com", "10001")).rejects.toThrow("location did not apply zip 10001");
      } else {
        await setDeliveryZipCode(page, "amazon.com", "10001");
        await expect(page.locator("#nav-global-location-popover-link").innerText()).resolves.toBe("Deliver to 10001");
      }
      expect(navigations).toHaveLength(expectedNavigations);
      expect(navigations.filter((tab) => tab !== page)).toHaveLength(expectedProbes);
      expect(context.pages()).toEqual([page]);
    } finally {
      await browser.close();
    }
  }, 30000);
});

describe("SERP lazy-load scrolling", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads the date-first-available value across locales", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

      await page.setContent(`
        <span id="productTitle">Ice Maker US</span>
        <div id="detailBullets_feature_div">
          <ul><li><span class="a-list-item">Date First Available: June 21, 2024</span></li></ul>
        </div>
      `);
      expect((await page.evaluate(extractProductDetailRanks)).dateFirstAvailable).toBe("2024-06-21");

      await page.setContent(`
        <span id="productTitle">Eismaschine DE</span>
        <div id="detailBullets_feature_div">
          <ul><li><span class="a-list-item">Im Angebot von amazon.de seit: 21. Juni 2024</span></li></ul>
        </div>
      `);
      expect((await page.evaluate(extractProductDetailRanks)).dateFirstAvailable).toBe("2024-06-21");

      await page.setContent(`
        <span id="productTitle">製氷機 JP</span>
        <div id="detailBullets_feature_div">
          <ul><li><span class="a-list-item">発売日: 2024年6月21日</span></li></ul>
        </div>
      `);
      expect((await page.evaluate(extractProductDetailRanks)).dateFirstAvailable).toBe("2024-06-21");

      await page.setContent(`<span id="productTitle">No date listing</span>`);
      expect((await page.evaluate(extractProductDetailRanks)).dateFirstAvailable).toBeNull();
    } finally {
      await browser.close();
    }
  }, 30000);

  it("reads the listing-asset flags (A+ / video / brand story)", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

      await page.setContent(`
        <span id="productTitle">Premium Ice Maker With Assets</span>
        <div id="averageCustomerReviews">
          <span id="acrPopover" title="4.7 out of 5 stars"></span>
          <span id="acrCustomerReviewText">120 ratings</span>
        </div>
        <div id="aplus_feature_div"><div class="aplus-module">A+ module</div></div>
        <div id="videoBlock"><div class="vse-player-container"></div></div>
        <div id="brandStory_feature_div">Brand story</div>
      `);
      expect(await page.evaluate(extractProductDetailRanks)).toMatchObject({
        hasAplusContent: true,
        hasVideo: true,
        hasBrandStory: true
      });

      await page.setContent(`
        <span id="productTitle">Bare Listing Ice Maker</span>
        <div id="averageCustomerReviews">
          <span id="acrPopover" title="4.1 out of 5 stars"></span>
          <span id="acrCustomerReviewText">12 ratings</span>
        </div>
      `);
      expect(await page.evaluate(extractProductDetailRanks)).toMatchObject({
        hasAplusContent: false,
        hasVideo: false,
        hasBrandStory: false
      });
    } finally {
      await browser.close();
    }
  }, 30000);

  it("keeps scrolling until the lazily appended batches stop growing the list", async () => {
    vi.stubEnv("AMAZON_SEARCH_SCROLL_DELAY_MS", "80");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await page.setContent(lazySearchFixture(16, 8, 48));

      const { products } = await extractSearchCardsWithScroll(page);

      expect(products).toHaveLength(48);
      expect(products.at(-1)?.asin).toBe("B0SCROLL047");
      expect(products[0]?.asin).toBe("B0SCROLL000");
      expect(await page.evaluate("window.__scrolls")).toBeGreaterThan(0);
    } finally {
      await browser.close();
    }
  }, 30000);

  it("does not scroll when the first paint already carries a full page", async () => {
    vi.stubEnv("AMAZON_SEARCH_SCROLL_DELAY_MS", "10");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await page.setContent(lazySearchFixture(48, 8, 48));

      const { products } = await extractSearchCardsWithScroll(page);

      expect(products).toHaveLength(48);
      expect(await page.evaluate("window.__scrolls")).toBe(0);
    } finally {
      await browser.close();
    }
  }, 30000);

  it("stops after stable passes when no further batch ever renders", async () => {
    vi.stubEnv("AMAZON_SEARCH_SCROLL_DELAY_MS", "10");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await page.setContent(lazySearchFixture(16, 0, 48));

      const { products } = await extractSearchCardsWithScroll(page);

      expect(products).toHaveLength(16);
      // Stable-pass cutoff (default 2) beats the 8-pass ceiling.
      expect(await page.evaluate("window.__scrolls")).toBeLessThanOrEqual(3);
    } finally {
      await browser.close();
    }
  }, 30000);

  it("ignores blank ASIN cards and reads fields updated during the final stable pass", async () => {
    vi.stubEnv("AMAZON_SEARCH_EXPECTED_CARDS", "3");
    vi.stubEnv("AMAZON_SEARCH_STABLE_PASSES", "2");
    vi.stubEnv("AMAZON_SEARCH_SCROLL_DELAY_MS", "10");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <article data-component-type="s-search-result" data-asin="B0STABLE01">
          <h2><span>Fixture</span></h2>
          <span class="a-price"><span class="a-offscreen">$40.99</span></span>
        </article>
        <article data-component-type="s-search-result" data-asin=""></article>
        <article data-component-type="s-search-result" data-asin="  "></article>
      `);

      let checks = 0;
      const { products } = await extractSearchCardsWithScroll(page, {
        async assertPageReady() {
          checks += 1;
          await page.locator(".a-offscreen").evaluate((element, price) => {
            element.textContent = price;
          }, checks === 1 ? "$41.99" : "$42.99");
        }
      });

      expect(checks).toBe(2);
      expect(products).toMatchObject([{ asin: "B0STABLE01", currentPrice: 42.99 }]);
    } finally {
      await browser.close();
    }
  }, 30000);

  it("reads the results header and skips scrolling when the page is already full", async () => {
    vi.stubEnv("AMAZON_SEARCH_SCROLL_DELAY_MS", "10");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      const header = "1-16 of over 10,000 results for ice maker";
      await page.setContent(lazySearchFixture(16, 8, 48, header));

      expect(await page.evaluate(extractSearchResultMeta)).toMatchObject({
        start: 1,
        end: 16,
        total: 10000,
        perPage: 16,
        text: header
      });

      const { products } = await extractSearchCardsWithScroll(page);

      // 16 of 16 per page: nothing can lazy-load, so no scroll pass runs.
      expect(products).toHaveLength(16);
      expect(await page.evaluate("window.__scrolls")).toBe(0);
    } finally {
      await browser.close();
    }
  }, 30000);

  it("returns what the first paint had when the job budget is already gone", async () => {
    vi.stubEnv("AMAZON_SEARCH_SCROLL_DELAY_MS", "10");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await page.setContent(lazySearchFixture(16, 8, 48));

      const { products } = await extractSearchCardsWithScroll(page, { deadlineAt: Date.now() - 1_000 });

      expect(products).toHaveLength(16);
      expect(await page.evaluate("window.__scrolls")).toBe(0);
    } finally {
      await browser.close();
    }
  }, 30000);
});

/**
 * A SERP-shaped document. Amazon writes the first batch of cards into the
 * initial HTML and appends `perScroll` more every time the viewport reaches the
 * bottom, which is exactly what the single-extract collector used to miss.
 */
function lazySearchFixture(initial: number, perScroll: number, total: number, headerText?: string): string {
  return `
    ${headerText ? `<div data-component-type="s-result-info-bar"><h2>${headerText}</h2></div>` : ""}
    <div id="results"></div>
    <script>
      window.__scrolls = 0;
      function makeCard(index) {
        const asin = "B0SCROLL" + String(index).padStart(3, "0");
        const card = document.createElement("div");
        card.setAttribute("data-component-type", "s-search-result");
        card.setAttribute("data-asin", asin);
        card.style.height = "140px";
        card.innerHTML =
          '<h2><a href="/dp/' + asin + '"><span>Scrolled Ice Maker ' + index + '</span></a></h2>' +
          '<img class="s-image" src="https://example.com/' + index + '.jpg">' +
          '<span class="a-price"><span class="a-offscreen">$' + (40 + index) + '.99</span></span>';
        return card;
      }
      function addCards(from, to) {
        const results = document.getElementById("results");
        for (let index = from; index < to; index += 1) results.appendChild(makeCard(index));
      }
      addCards(0, ${initial});
      window.addEventListener("scroll", function () {
        window.__scrolls += 1;
        const current = document.querySelectorAll('[data-component-type="s-search-result"]').length;
        if (current >= ${total}) return;
        addCards(current, Math.min(${total}, current + ${perScroll}));
      });
    </script>`;
}

describe("SERP merchandising signals", () => {
  it("reads merchandising signals and commercial fallbacks from search cards", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <div data-component-type="s-search-result" data-asin="B0BADGE001">
          <div data-cy="badge-recipe"><span class="a-badge-text">Amazon's Choice</span></div>
          <h2><a href="/dp/B0BADGE001"><span>Acme Nugget Ice Maker</span></a></h2>
          <i class="a-icon-star"><span class="a-icon-alt">4.6 out of 5 stars</span></i>
          <span>1K+ bought in past month</span>
          <span class="a-price"><span class="a-offscreen">$89.99</span></span>
        </div>
        <div data-component-type="s-search-result" data-asin="B0BADGE002">
          <h2><a href="/dp/B0BADGE002"><span>Best Seller Ice Maker Collection</span></a></h2>
          <span>2K+ bought in past month</span>
          <span class="a-price"><span class="a-offscreen">$49.99</span></span>
        </div>
        <div data-component-type="s-search-result" data-asin="B0BADGE003">
          <h2><a href="/dp/B0BADGE003"><span>GoveeLife Clear Ice Maker</span></a></h2>
          <span class="a-price"><span class="a-offscreen">$129.99</span></span>
        </div>
        <div data-component-type="s-search-result" data-asin="B0BADGE004">
          <div>Overall Pick</div>
          <h2><a href="/dp/B0BADGE004"><span>Compact Ice Maker</span></a></h2>
          <div hidden>Sponsored 9K+ bought in past month</div>
          <div>1,720 customer reviews</div>
          <div>$124.95 (3 used offers)</div>
          <span class="s-coupon-unclipped">Save $20</span>
          <span class="s-coupon-unclipped"> </span>
          <span class="s-coupon-unclipped">with coupon</span>
        </div>
      `);

      const products = await page.evaluate(extractSearchCards);

      expect(products.map(({ asin, cardBadge, boughtInPastMonth }) => ({ asin, cardBadge, boughtInPastMonth }))).toEqual([
        { asin: "B0BADGE001", cardBadge: "Amazon's Choice", boughtInPastMonth: 1000 },
        // A title that merely contains "Best Seller" must not become a badge.
        { asin: "B0BADGE002", cardBadge: null, boughtInPastMonth: 2000 },
        { asin: "B0BADGE003", cardBadge: null, boughtInPastMonth: null },
        { asin: "B0BADGE004", cardBadge: "Overall Pick", boughtInPastMonth: null }
      ]);
      expect(products[3]).toMatchObject({
        currentPrice: 124.95,
        reviewCount: 1720,
        couponText: "Save $20 with coupon",
        isSponsored: false
      });
    } finally {
      await browser.close();
    }
  }, 30000);
});

describe("amazon collector retry rules", () => {
  it("retries transient network disconnects from Playwright navigation", () => {
    expect(
      isRetryableAmazonNetworkError(
        "page.goto: net::ERR_CONNECTION_CLOSED at https://www.amazon.com/Best-Sellers-Appliances-Ice-Makers/zgbs/appliances/2399939011"
      )
    ).toBe(true);
    expect(isRetryableAmazonNetworkError("Client network socket disconnected before secure TLS connection was established")).toBe(true);
    expect(isRetryableAmazonNetworkError("Amazon Best Sellers strict count failed for Ice makers")).toBe(false);
  });

  it("stops only optional Best Sellers pages when Amazon returns a missing page", () => {
    const missingPage = new Error('Amazon returned a missing page for category "Ice makers" page 3. Screenshot: no-bestseller-cards.png');

    expect(isOptionalBestSellerPageEnd(missingPage, 3, 2, 60)).toBe(true);
    expect(isOptionalBestSellerPageEnd(missingPage, 2, 2, 60)).toBe(false);
    expect(isOptionalBestSellerPageEnd(missingPage, 3, 2, 0)).toBe(false);
    expect(isOptionalBestSellerPageEnd(new Error("Amazon blocked category collection"), 3, 2, 60)).toBe(false);
  });
});
