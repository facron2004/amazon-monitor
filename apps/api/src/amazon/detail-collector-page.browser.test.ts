import { chromium } from "playwright";
import { expect, it } from "vitest";
import { readDetailWithRetry } from "./detail-collector-page.js";

it.each([
  { mode: "dom", rating: 4.6, reviewCount: 2345 },
  { mode: "partial", rating: 4.4, reviewCount: 2345 },
  { mode: "embedded", rating: 4.7, reviewCount: 876 }
])("reads late metrics from a $mode detail page", async ({ mode, rating, reviewCount }) => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <h1 id="productTitle">Fixture Ice Maker</h1>
      <span id="priceblock_ourprice">$129.99</span>
      <span id="acrPopover" title="${mode === "partial" ? "4.4 out of 5 stars" : "Loading rating"}"></span>
      <span id="acrCustomerReviewText">Loading reviews</span>
      <div id="couponFeatureDiv">Save $10 with coupon</div>
      <div id="SalesRank">Best Sellers Rank #7 in Ice Makers</div>
    `);
    await page.evaluate((fixtureMode) => {
      const rating = document.getElementById("acrPopover");
      const count = document.getElementById("acrCustomerReviewText");
      if (fixtureMode === "partial") setTimeout(() => rating?.remove(), 200);
      if (fixtureMode === "dom") setTimeout(() => rating?.setAttribute("title", "4,6 von 5 Sternen"), 200);
      setTimeout(() => {
        if (fixtureMode === "embedded") {
          const payload = document.createElement("div");
          payload.dataset.state = JSON.stringify({ averageCustomerReviews: { reviewCount: 876, value: 4.7 } });
          document.body.append(payload);
        } else {
          count?.setAttribute("aria-label", "2,345 ratings");
        }
        document.getElementById("couponFeatureDiv")?.remove();
      }, 450);
    }, mode);

    await expect(readDetailWithRetry(page)).resolves.toMatchObject({
      rating,
      reviewCount,
      currentPrice: 129.99,
      bsrRank: 7,
      couponText: null
    });
  } finally {
    await browser.close();
  }
}, 15000);
