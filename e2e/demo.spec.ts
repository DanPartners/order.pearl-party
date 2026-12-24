import { expect, test, type Page } from "@playwright/test";
import { payingWith, toCheck, toPay } from "./checkout";
import { cloud } from "./cloud-shop";

/**
 * The demo shops, from the cloud like any shop (DAN-110): Takoyaki Party at
 * `/demo`, Pearl Party at `/pearl-party` and The Oak Room at
 * `/the-oak-room`, three of the demos a Dan cloud makes when it starts
 * (DAN-105). The
 * site knows a shop is a demo only from the cloud's answer. Orders are real
 * orders in the demo, followed live, and the cloud moves them on by itself
 * with no dashboard open: preparing 10 seconds after they are placed, ready
 * at 30 (the cloud's src/sync.rs, checked every 5 seconds). A card is never
 * charged: the pretend wallet comes up before the order is sent, and Stripe
 * is never loaded.
 *
 * What has to run: MongoDB and a Dan cloud on :2290 with its ordering site
 * at http://localhost:3001 (DAN_ORDER_SITE), started on a database where the
 * demos were made fresh; and this site on :3001 against that cloud
 * (playwright.config.ts). The stand-in Stripe is not needed. See the README,
 * Tests.
 *
 *   DAN_E2E_CLOUD=http://localhost:2290 npx playwright test e2e/demo.spec.ts
 */
test.describe("the demo shops", () => {
  test.skip(!cloud, "Set DAN_E2E_CLOUD to a local Dan cloud that has made its demo shops.");
  // The cloud moves an order to ready about 30 seconds after it is placed.
  test.setTimeout(120_000);

  const cloudOrigin = () => new URL(cloud).origin;

  /** A phone number of the test's own: the cloud takes 3 orders a phone in 10 minutes. */
  const phone = () => `07700 9${String(Math.floor(Math.random() * 100_000)).padStart(5, "0")}`;

  /**
   * A demo shop's menu, with nothing kept from before. The page calls the cloud
   * as a caller of its own: the cloud takes 30 orders from one address at a
   * demo shop in 10 minutes (5 at any other shop), and a local cloud reads the
   * address from do-connecting-ip (its default, DAN-158).
   */
  async function fresh(page: Page, shop: "demo" | "pearl-party" | "the-oak-room", name: string) {
    const caller = `10.110.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
    await page.route(`${cloudOrigin()}/graphql**`, (route) => route.continue({ headers: { ...route.request().headers(), "do-connecting-ip": caller } }));
    await page.goto(`/${shop}`);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.getByTestId("shop-hero")).toContainText(name);
    await expect(page.getByTestId("demo-ribbon")).toBeVisible();
  }

  /**
   * Every request that goes anywhere but the site and the cloud, and every one
   * to Stripe. A demo never loads Stripe.js, so neither list may have anything.
   */
  function watchRequests(page: Page, site: string) {
    const outside: string[] = [];
    const stripe: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.hostname === "stripe.com" || url.hostname.endsWith(".stripe.com") || url.hostname.endsWith("stripe.network")) stripe.push(request.url());
      if (url.protocol.startsWith("http") && url.origin !== site && url.origin !== cloudOrigin()) outside.push(request.url());
    });
    return { outside, stripe };
  }

  /** Nothing went to Stripe, nothing left for anywhere else, and the page has no Stripe in it. */
  async function noStripe(page: Page, seen: { outside: string[]; stripe: string[] }) {
    expect(seen.stripe).toEqual([]);
    expect(seen.outside).toEqual([]);
    expect(await page.evaluate(() => "Stripe" in window)).toBe(false);
    await expect(page.locator('script[src*="stripe"]')).toHaveCount(0);
  }

  /** The bill: on a phone it peeks, and a tap brings it up; beside the menu it is up already. */
  async function openBill(page: Page) {
    await page.getByTestId("basket-bar").click();
    await expect(page.getByTestId("checkout-step")).toBeVisible();
  }

  /** Sends a card order on a demo: the pretend wallet comes up first, and the order goes once it is confirmed. */
  async function payWithWallet(page: Page) {
    await expect(payingWith(page, "card")).toHaveCount(1);
    await page.getByTestId("send-order").click();
    await expect(page.getByTestId("wallet-sheet")).toBeVisible();
    await page.getByTestId("wallet-confirm").click();
    await expect(stamped(page, "paid")).toBeVisible();
  }

  /** The order went through: the bill's stamp says how, and once the bill has lifted off it, the order's own page does (paid, or still to pay). */
  const stamped = (page: Page, kind: "paid" | "sent") =>
    page.locator(`[data-testid="bill-stamp"][data-kind="${kind}"], [data-testid="order-status"][data-payment="${kind === "paid" ? "paid" : "due"}"]`).first();

  test("Takoyaki Party: the wallet before sending, paid at once, and the cloud moves the order to Ready", async ({ page, baseURL }) => {
    const seen = watchRequests(page, new URL(baseURL!).origin);
    await fresh(page, "demo", "Takoyaki Party");
    // The card carries a mark; what the allergens are is on the item's sheet (DAN-114, back with DAN-188).
    await expect(page.getByTestId("allergens-1")).toHaveText("Allergens");
    await expect(page.getByTestId("menu-search-open")).toBeVisible();
    // The photos are the demo's own, served by the cloud like any shop's.
    const photo = new RegExp(`^${cloudOrigin()}/shops/demo/images/[0-9a-f]{64}/thumb\\.jpg$`);
    await expect(page.getByTestId("photo-1")).toHaveAttribute("src", photo);

    // 8 pieces of the classic, two of them: £8.50 each.
    await page.getByTestId("choose-1").click();
    const sheet = page.getByTestId("dish-chooser");
    // Food has the item sheet with its photo; only a drink is built in the studio (DAN-120).
    await expect(sheet).not.toHaveAttribute("data-studio");
    await expect(sheet.getByRole("img", { name: "Original Osaka" })).toHaveAttribute("src", /\/shops\/demo\/images\/[0-9a-f]{64}\/large\.jpg$/);
    await expect(sheet.getByTestId("chooser-allergens")).toContainText("Gluten");
    await sheet.getByTestId("choice-eight").check();
    // The price is said once, on the button: for one, then for two.
    await expect(sheet.getByTestId("chooser-add-price")).toHaveText("£8.50");
    await sheet.getByRole("button", { name: "Add", exact: true }).click();
    await expect(sheet.getByTestId("chooser-qty")).toHaveText("2");
    await expect(sheet.getByTestId("chooser-add-price")).toHaveText("£17.00");
    await sheet.getByTestId("chooser-add").click();
    await expect(sheet).toBeHidden();
    await expect(page.getByTestId("in-order-1")).toHaveText("2 in your order");

    await openBill(page);
    await expect(page.getByTestId("checkout-total")).toHaveText("£17.00");
    await expect(page.getByTestId("checkout-line")).toHaveCount(1);
    await toPay(page);
    // The one way to pay a stall takes.
    await expect(payingWith(page, "card")).toHaveCount(1);
    await expect(page.getByTestId("checkout-step")).toContainText("nothing is charged");

    // The bill's one button says what it does and for how much (DAN-114).
    await expect(page.getByTestId("send-order")).toContainText("Pay £17.00");
    // Cancelled in the wallet: it goes back down, nothing is sent, and the bill is still there to pay.
    await page.getByTestId("send-order").click();
    await expect(page.getByTestId("wallet-sheet")).toBeVisible();
    await page.getByTestId("wallet-sheet").getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByTestId("wallet-sheet")).toHaveCount(0);
    await expect(page.getByTestId("send-order")).toHaveAttribute("data-state", "idle");
    await expect(page.getByTestId("bill-stamp")).toHaveCount(0);
    await expect(page.getByTestId("checkout-step")).toHaveAttribute("data-step", "pay");
    await expect(page).not.toHaveURL(/\/order\//);

    // Confirmed: sent, and paid at once.
    await payWithWallet(page);
    const status = page.getByTestId("order-status");
    await expect(status).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/\/demo\/order\/[0-9a-f]{32}$/);
    await expect(page.getByTestId("order-number")).toHaveText(/^#\d+$/);
    const number = await page.getByTestId("order-number").textContent();
    await expect(page.getByTestId("order-status")).toHaveAttribute("data-payment", "paid");
    // No drink the site draws is on this order: its page has no cups (DAN-120).
    await expect(page.getByTestId("order-cups")).toHaveCount(0);
    await expect(page.getByTestId("demo-note")).toContainText("moves on by itself");
    // Seen from the shop's side: the demo's board on its dashboard, as its visitor, in a new tab (DAN-111).
    const dashboard = page.getByTestId("demo-dashboard");
    await expect(dashboard).toHaveAccessibleName("Open the shop's dashboard (opens in a new tab)");
    await expect(dashboard).toHaveAttribute("href", /^https?:\/\/[^/]+\/shop\/orders\?demo=demo$/);
    await expect(dashboard).toHaveAttribute("target", "_blank");
    await expect(dashboard).toHaveAttribute("rel", "noopener noreferrer");

    // Followed live as the cloud moves it on.
    await expect(status).toHaveAttribute("data-status", "preparing", { timeout: 25_000 });
    await expect(page.getByTestId("order-stations")).toHaveAttribute("data-station", "1");
    await expect(status).toHaveAttribute("data-status", "ready", { timeout: 45_000 });
    await expect(page.getByTestId("order-stations")).toHaveAttribute("data-station", "2");
    await expect(page.getByTestId("order-ready")).toContainText(number!);
    await expect(page).toHaveTitle(new RegExp(`Ready · ${number}`));

    // The menu finds the order again.
    await page.getByRole("link", { name: /Takoyaki Party/ }).click();
    await expect(page.getByTestId("your-order")).toHaveAttribute("data-status", "ready");
    await noStripe(page, seen);
  });

  test("pays at the counter: told to go there, stamped PAID once the shop marks it paid, and starts again from the ribbon (DAN-118)", async ({ page }) => {
    // Pearl Party takes payment by card or at the counter; Takoyaki Party, a stall, by card only.
    await fresh(page, "pearl-party", "Pearl Party");
    await page.getByTestId("choose-3").click();
    await page.getByTestId("chooser-add").click();
    await openBill(page);
    await toPay(page, { payWith: "at_shop", name: "Sam", phone: phone() });
    await expect(page.getByTestId("checkout-step")).toContainText("Pay at the counter");
    await page.getByTestId("send-order").click();
    await expect(page.getByTestId("wallet-sheet")).toHaveCount(0);
    await expect(stamped(page, "sent")).toBeVisible();
    await expect(page.getByTestId("order-status")).toHaveAttribute("data-payment", "due", { timeout: 10_000 });
    await expect(page.getByTestId("order-number")).toHaveText(/^#\d+$/);

    // Sent, and what to do now: pay at the counter, on the order's own card (DAN-219). Nothing says it is paid yet.
    await expect(page.getByTestId("pay-at-counter")).toContainText("Pay at the counter");
    await expect(page.getByTestId("order-message")).toHaveText("Sent. The shop starts it once you have paid.");
    await expect(page.getByTestId("order-status")).toHaveAttribute("data-status", "new");
    await expect(page.getByTestId("bill-payment")).toHaveCount(0);
    await expect(page.getByTestId("order-payment")).toHaveCount(0);

    // With no dashboard open the demo is the shop: it marks the order paid about 10 seconds in,
    // and the page shows it as a card payment is shown: paid, with the payment on the bill.
    await expect(page.getByTestId("order-status")).toHaveAttribute("data-payment", "paid", { timeout: 30_000 });
    await expect(page.getByTestId("pay-at-counter")).toHaveCount(0);
    await expect(page.getByTestId("bill-payment")).toContainText("Paid at the shop");
    // Paid, it leaves New at the next pass.
    await expect(page.getByTestId("order-status")).toHaveAttribute("data-status", "preparing", { timeout: 15_000 });

    await page.getByTestId("demo-start-again").click();
    await expect(page.getByTestId("shop-hero")).toBeVisible();
    await expect(page.getByTestId("your-order")).toHaveCount(0);
    await expect(page.getByTestId("basket-bar")).toHaveCount(0);
  });

  test("The Oak Room: a visitor is seated at a free demo table, with no table link to pass on (RK, 17 Dec 2026)", async ({ page }) => {
    await fresh(page, "the-oak-room", "The Oak Room");
    // A demo has no card to scan. Not at a table yet: the menu offers one.
    await expect(page.getByTestId("table-name")).toHaveCount(0);
    const offer = page.getByTestId("demo-table");
    await expect(offer).toContainText("We seat you at a free demo table. No card is charged.");
    const sit = page.getByTestId("demo-table-sit");
    await expect(sit).toHaveText("Try ordering at a table");

    // Seated by the cloud at a table nobody is at: the table's name is up and the offer has gone.
    await sit.click();
    await expect(page.getByTestId("table-name")).toHaveText(/^Table \S+/);
    await expect(page.getByTestId("ordering-for")).toHaveText(/Eat in · Table /);
    await expect(offer).toHaveCount(0);
    // The address carries no table and no key, and the seat is kept for the tab.
    expect(new URL(page.url()).search).toBe("");
    const table = await page.getByTestId("table-name").textContent();
    await page.reload();
    await expect(page.getByTestId("table-name")).toHaveText(table!);

    // Another visitor is given a table of their own.
    const other = await page.context().browser()!.newContext();
    try {
      const second = await other.newPage();
      await fresh(second, "the-oak-room", "The Oak Room");
      await second.getByTestId("demo-table-sit").click();
      await expect(second.getByTestId("table-name")).toHaveText(/^Table \S+/);
      await expect(second.getByTestId("table-name")).not.toHaveText(table!);
    } finally {
      await other.close();
    }

    // The cloud closes a demo's table once nothing was done at it for 15 minutes, too long to wait for here: the phone
    // is told as it is then, with the seat gone and the notice kept. No card to scan, so the line points at the button.
    await page.evaluate(() => {
      sessionStorage.removeItem("dan.customer.seat:the-oak-room");
      sessionStorage.setItem("dan.customer.table-notice:the-oak-room", "closed");
    });
    await page.reload();
    await expect(page.getByTestId("table-notice")).toContainText("This demo table has closed. You can sit at another one below.");
    await expect(page.getByTestId("table-notice")).not.toContainText("Scan the code");
    // The button is there to sit again. Not pressed: this test keeps to two of the demo's eight tables on each project.
    await expect(page.getByTestId("demo-table-sit")).toBeVisible();
  });

  test("on a phone the bill peeks, comes up with a tap, and goes down with the back button", async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) >= 1024, "Beside the menu the bill is always up.");
    await fresh(page, "demo", "Takoyaki Party");
    await page.getByTestId("choose-5").click();
    await page.getByTestId("chooser-add").click();
    const bill = page.getByTestId("bill");
    await expect(bill).toHaveAttribute("data-bill-state", "peek");
    await openBill(page);
    await expect(bill).toHaveAttribute("data-bill-state", "open");
    await page.goBack();
    await expect(bill).toHaveAttribute("data-bill-state", "peek");
    // A line taken off the bill fades; the last one taken off sends the bill away.
    await openBill(page);
    await page.getByRole("button", { name: "Remove one: 5" }).click();
    await expect(bill).toHaveAttribute("data-bill-state", "away");
  });

  test("Pearl Party: a finger tips the cup in the studio, and it is put right a while after it is let go", async ({ page }) => {
    await fresh(page, "pearl-party", "Pearl Party");
    await page.getByTestId("choose-5").click();
    const sheet = page.getByTestId("dish-chooser");
    const cup = sheet.getByTestId("cup-live");
    await expect(cup).toBeVisible();
    await expect(sheet.locator(".studio__traveller")).toHaveCount(0, { timeout: 10_000 });
    // Only a cup drawn in 3D can be tipped: where a browser cannot draw one, the flat cup stands and there is nothing to try.
    const drawn = await expect(cup).toHaveAttribute("data-cup", "live", { timeout: 30_000 }).then(() => true, () => false);
    test.skip(!drawn, "This browser does not draw the cup in 3D.");
    await sheet.getByTestId("choice-pearls").check();

    const reduced = await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
    const box = (await cup.boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height * 0.15];
    // A finger on the cup is on the live cup, not on the flat one that held its place.
    expect(await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.tagName, [x, y])).toBe("CANVAS");
    await page.mouse.move(x, y);
    await page.mouse.down();
    // Far enough to tip it right over, where everything in it falls out (DAN-127).
    for (let step = 1; step <= 16; step++) await page.mouse.move(x, y + step * 20);
    if (reduced) {
      // Where motion is kept down the cup is not tipped at all.
      await expect(cup).not.toHaveAttribute("data-held");
      await page.mouse.up();
      await expect(cup).not.toHaveAttribute("data-held");
      return;
    }
    await expect(cup).toHaveAttribute("data-held", "true");
    // The drink is still the drink: tipping it changes nothing about the order.
    await expect(sheet.getByTestId("recipe-toppings")).toHaveText("Pearls");
    await expect(sheet.getByTestId("chooser-add-price")).toHaveText("£5.50");
    await page.mouse.up();
    // It rests as it was left, and three seconds on it is put right.
    await page.waitForTimeout(1500);
    await expect(cup).toHaveAttribute("data-held", "true");
    await expect(cup).not.toHaveAttribute("data-held", { timeout: 6_000 });
    await expect(sheet.getByTestId("chooser-add-price")).toHaveText("£5.50");
  });

  test("Pearl Party: the 3D cup can be turned off for the drink's photo, and the phone remembers (DAN-127)", async ({ page }) => {
    await fresh(page, "pearl-party", "Pearl Party");
    await page.getByTestId("choose-3").click();
    const sheet = page.getByTestId("dish-chooser");
    const cup = sheet.getByTestId("cup-live");
    const button = sheet.getByTestId("cup-switch");
    await expect(cup).toBeVisible();
    // The switch is only where there is something to switch between: a browser that cannot draw in 3D has the photo, and no switch.
    const drawn = await expect(cup).toHaveAttribute("data-cup", "live", { timeout: 30_000 }).then(() => true, () => false);
    if (!drawn) await expect(button).toHaveCount(0);
    test.skip(!drawn, "This browser does not draw the cup in 3D.");

    // Lit, the cup is drawn in 3D. It is a button a finger can find: 44 pixels each way at the least, and named.
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(button).toHaveAccessibleName("3D cup");
    const size = (await button.boundingBox())!;
    expect(Math.round(size.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(size.height)).toBeGreaterThanOrEqual(44);

    // Turned off, nothing is drawn in 3D: the drink's photo is in the cup's place.
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(cup).toHaveAttribute("data-cup", "still");
    await expect(cup.locator("canvas")).toHaveCount(0);
    await expect(sheet.getByTestId("cup-photo")).toBeVisible();
    // The drink is built as before: the strip says what is chosen, and the price follows.
    await sheet.getByTestId("choice-large").check();
    await expect(sheet.getByTestId("recipe-size")).toHaveText("Large");
    await expect(sheet.getByTestId("chooser-add-price")).toHaveText("£5.70");

    // The phone remembers: another drink, and the page loaded again, open on the photo.
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    await expect(sheet).toBeHidden();
    await page.reload();
    await expect(page.getByTestId("shop-hero")).toBeVisible();
    await page.getByTestId("choose-9").click();
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(sheet.locator(".studio__traveller")).toHaveCount(0, { timeout: 10_000 });
    await expect(cup).toHaveAttribute("data-cup", "still");
    await expect(sheet.getByTestId("cup-photo")).toHaveAttribute("src", /^\/_next\/static\/media\/matcha-red-bean-latte-720\.[^/]+\.webp$/);
    await expect(cup.locator("canvas")).toHaveCount(0);

    // And a tap brings the 3D cup back, in the photo's place.
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(cup).toHaveAttribute("data-cup", "live", { timeout: 30_000 });
  });

  test("Pearl Party: Back closes the studio and the customer stays on the menu; closed by its own button, it takes no Back (DAN-249)", async ({ page }) => {
    await fresh(page, "pearl-party", "Pearl Party");
    const sheet = page.getByTestId("dish-chooser");
    await page.getByTestId("choose-1").click();
    await expect(sheet).toBeVisible();
    await page.goBack();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(/\/pearl-party$/);
    // Its cup is on its card again, and nothing was put in the order.
    await expect(page.getByTestId("cup-1")).not.toHaveAttribute("data-away");
    await expect(page.getByTestId("bill")).toHaveAttribute("data-bill-state", /away|open/);
    await expect(page.getByTestId("bill")).not.toContainText("Classic Pearl Milk Tea");

    await page.getByTestId("choose-1").click();
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await page.waitForTimeout(300);
    await page.goBack();
    await expect(page).toHaveURL("about:blank");
  });

  test("on a phone the bill stays up on all three steps, and the browser's back goes from paying to the ways to pay, the order, then the menu (DAN-165, DAN-218)", async ({ page }) => {
    // A phone's size on any project, so the bill is a sheet over the menu and not beside it.
    await page.setViewportSize({ width: 390, height: 844 });
    await fresh(page, "pearl-party", "Pearl Party");
    await page.getByTestId("choose-3").click();
    await page.getByTestId("chooser-add").click();
    await openBill(page);
    const bill = page.getByTestId("bill");
    const shown = page.getByTestId("checkout-step");
    await expect(shown).toHaveAttribute("data-step", "order");
    await expect(page.getByTestId("checkout-progress")).toHaveText("Step 1 of 3");
    await expect(bill).toHaveAttribute("data-bill-state", "open");
    await toPay(page, { payWith: "card" });
    await expect(page.getByTestId("checkout-progress")).toHaveText("Step 3 of 3");
    await expect(bill).toHaveAttribute("data-bill-state", "open");
    await page.goBack();
    await expect(shown).toHaveAttribute("data-step", "check");
    await expect(page.getByTestId("checkout-progress")).toHaveText("Step 2 of 3");
    await expect(page.getByTestId("allergen-confirm")).toBeChecked();
    // Forward again, the way chosen is chosen still.
    await page.goForward();
    await expect(payingWith(page, "card")).toHaveCount(1);
    await page.goBack();
    await page.goBack();
    await expect(shown).toHaveAttribute("data-step", "order");
    await expect(bill).toHaveAttribute("data-bill-state", "open");
    await page.goBack();
    await expect(bill).toHaveAttribute("data-bill-state", "peek");
    await expect(page.getByTestId("shop-hero")).toBeVisible();
    // A name from the longer checkout before (DAN-76), as a page left open since then has: the bill comes up, at the step that asks it now.
    await page.evaluate(() => {
      window.location.hash = "details";
    });
    await expect(bill).toHaveAttribute("data-bill-state", "open");
    await expect(shown).toHaveAttribute("data-step", "pay");
    await expect(page).toHaveURL(/#pay$/);
    // Loaded again, what was ticked and chosen is gone: it starts where there is something to do.
    await page.reload();
    await expect(shown).toHaveAttribute("data-step", "check");
    await expect(page).toHaveURL(/#check$/);
  });

  test("Pearl Party: a drink's size, sugar, ice and toppings on the bill, paid with the wallet, its own order", async ({ page, baseURL }) => {
    const seen = watchRequests(page, new URL(baseURL!).origin);
    await fresh(page, "pearl-party", "Pearl Party");
    // A drink's picture is the studio photo of its cup (DAN-127), a file of the site's own: its card has no photo from the cloud.
    await expect(page.getByTestId("cup-1")).toBeVisible();
    await expect(page.getByTestId("cup-11")).toBeAttached();
    await expect(page.locator('[data-testid^="photo-"]')).toHaveCount(0);
    const taken = page.getByTestId("cup-1").locator("img");
    await expect(taken).toHaveAttribute("src", /^\/_next\/static\/media\/classic-pearl-milk-tea-360\.[^/]+\.webp$/);
    await expect(taken).toHaveAttribute("data-loaded", "true");
    await expect(page.locator(".cup-picture[data-photo]")).toHaveCount(11);
    await expect(page.getByTestId("allergens-8")).toHaveText("Allergens");

    // A Large Taro Milk Tea, half sugar, less ice, with pearls and egg pudding: £4.90 + £0.80 + £0.60 + £0.70.
    await page.getByTestId("choose-3").click();
    const sheet = page.getByTestId("dish-chooser");
    // A drink is built in the studio (DAN-120): the whole screen, its cup in view throughout.
    await expect(sheet).toHaveAttribute("data-studio", "true");
    await expect(sheet.getByTestId("cup-live")).toBeVisible();
    await expect.poll(async () => (await sheet.boundingBox())?.height).toBe(page.viewportSize()!.height);
    await expect(sheet.getByRole("img", { name: "Taro Milk Tea" })).toBeVisible();
    // The drink's photo holds the cup's place on the stage until the live cup has drawn, and for good where 3D cannot be drawn.
    await expect(sheet.getByTestId("cup-live")).toHaveAttribute("data-photo", "true");
    await expect(sheet.getByTestId("cup-photo")).toHaveAttribute("src", /^\/_next\/static\/media\/taro-milk-tea-720\.[^/]+\.webp$/);
    // The card's cup travels to the stage and the live cup takes over: nothing of it is left on the way, and the card has its cup back.
    await expect(sheet.locator(".studio__traveller")).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByTestId("cup-3")).not.toHaveAttribute("data-away");
    await expect(sheet.getByTestId("chooser-allergens")).toContainText("Milk");
    // The price on the button is drawn as wide as it is: measured before the sheet was open, it was drawn 0 wide.
    const buttonPrice = sheet.getByTestId("chooser-add-price");
    await expect(buttonPrice).toHaveText("£4.90");
    await expect.poll(async () => (await buttonPrice.boundingBox())?.width ?? 0).toBeGreaterThan(20);
    await expect(sheet.getByTestId("choice-regular")).toBeChecked();
    await expect(sheet.getByTestId("choice-sugar-100")).toBeChecked();
    await expect(sheet.getByTestId("choice-ice-normal")).toBeChecked();
    await sheet.getByTestId("choice-large").check();
    await sheet.getByTestId("choice-sugar-50").check();
    await sheet.getByTestId("choice-ice-less").check();
    await sheet.getByTestId("choice-pearls").check();
    await sheet.getByTestId("choice-pudding").check();
    await expect(sheet.getByTestId("choice-allergens-pudding")).toContainText("Eggs");
    await expect(buttonPrice).toHaveText("£7.00");
    // The strip says what is in the cup so far, and the allergens are those of the drink as built.
    await expect(sheet.getByTestId("recipe-size")).toHaveText("Large");
    await expect(sheet.getByTestId("recipe-sugar")).toHaveText("50% sugar");
    await expect(sheet.getByTestId("recipe-ice")).toHaveText("Less ice");
    await expect(sheet.getByTestId("recipe-toppings")).toHaveText("2 chosen");
    await expect(sheet.getByTestId("chooser-allergens")).toContainText("Eggs · Milk");
    // The cup stays in view while the choices are scrolled.
    await sheet.getByTestId("choice-pudding").scrollIntoViewIfNeeded();
    await expect(sheet.getByTestId("cup-live")).toBeInViewport();
    await expect(sheet.getByTestId("cup-live")).toHaveAttribute("data-size", "large");
    await sheet.getByTestId("chooser-add").click();
    await expect(sheet).toBeHidden();

    // The cheese foam drink does not offer cheese foam again; as it comes, £5.20.
    await page.getByTestId("choose-10").click();
    await expect(sheet.getByTestId("choice-pearls")).toBeVisible();
    await expect(sheet.getByTestId("choice-cheese-foam")).toHaveCount(0);
    await sheet.getByTestId("chooser-add").click();
    await expect(sheet).toBeHidden();

    await openBill(page);
    await expect(page.getByTestId("checkout-total")).toHaveText("£12.20");
    const lines = page.getByTestId("checkout-line");
    await expect(lines).toHaveCount(2);
    for (const named of ["Large", "50% sugar", "Less ice", "Pearls", "Egg pudding"]) await expect(lines.first()).toContainText(named);
    // Each drink has its cup beside its line, as it was built (DAN-120): the large one, and the one as it comes.
    await expect(lines.first().getByTestId("line-cup")).toHaveAttribute("data-size", "large");
    await expect(lines.nth(1).getByTestId("line-cup")).toHaveAttribute("data-size", "regular");
    // A step of the checkout fades, and the paid bill lifts away, as copies of themselves: their cups must not go blank on the way (DAN-249).
    await page.evaluate(() => {
      const copies: Record<string, { cups: number; blank: number; colourless: number }> = {};
      (window as unknown as { copies: typeof copies }).copies = copies;
      new MutationObserver(() => {
        for (const name of ["step-ghost", "slip-away"]) {
          const copy = document.querySelector(`.${name}`);
          if (!copy || copies[name]) continue;
          const drawn = [...copy.querySelectorAll<HTMLCanvasElement>('.cup-picture[data-drawn="true"] canvas')];
          const painted = [...copy.querySelectorAll('.cup-picture__still [fill^="url("]')];
          copies[name] = {
            cups: copy.querySelectorAll(".line-cup").length,
            blank: drawn.filter((canvas) => !canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data.some(Boolean)).length,
            colourless: painted.filter((part) => !copy.querySelector(part.getAttribute("fill")!.slice(4, -1))).length,
          };
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    await toPay(page, { payWith: "card" });
    await payWithWallet(page);

    const status = page.getByTestId("order-status");
    await expect(status).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/\/pearl-party\/order\/[0-9a-f]{32}$/);
    // Where motion is kept down nothing is copied: one page simply gives way to the next.
    const whole = { cups: 2, blank: 0, colourless: 0 };
    const reduced = await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
    expect(await page.evaluate(() => (window as unknown as { copies: unknown }).copies)).toEqual(reduced ? {} : { "step-ghost": whole, "slip-away": whole });
    await expect(page.getByTestId("order-status")).toHaveAttribute("data-payment", "paid");
    // The order's drinks are at the head of its page (DAN-120): the first one's cup, live, as it was built, and the other beside it.
    const cups = page.getByTestId("order-cups");
    await expect(cups).toHaveAttribute("data-progress", /^(empty|made)$/);
    await expect(cups.getByTestId("cup-live")).toHaveAttribute("data-size", "large");
    await expect(cups.getByRole("img", { name: "Taro Milk Tea" })).toBeVisible();
    await expect(cups.getByTestId("order-cup-pick")).toHaveCount(2);
    await expect(status).toHaveAttribute("data-status", "preparing", { timeout: 25_000 });
    // Being made, the drink is in the cup, and its photo is what stands in for it (DAN-127); a tap on the other drink brings its cup forward.
    await expect(cups).toHaveAttribute("data-progress", "made");
    await expect(cups.getByTestId("cup-live")).toHaveAttribute("data-photo", "true");
    await cups.getByTestId("order-cup-pick").nth(1).click();
    await expect(cups.getByTestId("cup-live")).toHaveAttribute("data-size", "regular");
    await expect(cups.getByRole("img", { name: "Cheese Foam Jasmine" })).toBeVisible();

    // Takoyaki Party, in the same browser, knows nothing of Pearl Party's order.
    await page.goto("/demo");
    await expect(page.getByTestId("shop-hero")).toContainText("Takoyaki Party");
    await expect(page.getByTestId("your-order")).toHaveCount(0);
    await noStripe(page, seen);
  });

  test("a card order goes to the kitchen without your details, which are added after; paying at the counter needs them first (DAN-117, DAN-165)", async ({ page }) => {
    // Pearl Party takes payment by card or at the counter; Takoyaki Party, a stall, by card only.
    await fresh(page, "pearl-party", "Pearl Party");
    await page.getByTestId("choose-3").click();
    await page.getByTestId("chooser-add").click();
    await openBill(page);
    await toCheck(page);
    await expect(page.getByTestId("pay-card")).toBeVisible();
    await expect(page.getByTestId("pay-at_shop")).toBeVisible();
    // A note for the shop, over the ways to pay: a line to tap, which opens its field, ready to type in.
    await expect(page.getByLabel("Note for the shop")).toHaveCount(0);
    await page.getByTestId("add-note").click();
    const note = page.getByLabel("Note for the shop");
    await expect(note).toBeFocused();
    await page.keyboard.type("Less sweet please");

    // Paying at the counter: the details are a must, asked for with it before the order goes.
    await page.getByTestId("pay-at_shop").click();
    await expect(page.getByTestId("checkout-details")).toBeVisible();
    await expect(page.getByTestId("details-later")).toHaveCount(0);
    let asked = 0;
    page.on("request", (request) => {
      if ((request.postData() ?? "").includes("placeOrder")) asked += 1;
    });
    await page.getByTestId("send-order").click();
    await expect(page.getByText("Enter your name.")).toBeInViewport();
    await expect(page.getByTestId("checkout-step")).toHaveAttribute("data-step", "pay");
    expect(asked).toBe(0);

    // By card, chosen after all, they are not asked for: the page says they can be added after.
    await page.getByTestId("checkout-back").click();
    await expect(note).toHaveValue("Less sweet please");
    await page.getByTestId("pay-card").click();
    await expect(page.getByTestId("checkout-details")).toHaveCount(0);
    await expect(page.getByTestId("details-later")).toHaveText("No name or phone needed now. You can add them on your order page after sending.");

    // Paid with the wallet: sent with the note, with no name or phone, and paid.
    await page.screenshot({ path: test.info().outputPath("pay-details-later.png") });
    const sent = page.waitForRequest((request) => request.url().includes("/graphql") && (request.postData() ?? "").includes("placeOrder"));
    await payWithWallet(page);
    const input = (JSON.parse((await sent).postData()!) as { variables: { input: { customerName: string; phone: string; payWith: string; notes: string } } }).variables.input;
    expect(input).toMatchObject({ customerName: "", phone: "", payWith: "card", notes: "Less sweet please" });
    const status = page.getByTestId("order-status");
    await expect(status).toBeVisible({ timeout: 10_000 });
    await expect(status).toHaveAttribute("data-payment", "paid");

    // On the order page: the name and phone are added, and shown with Change.
    const mine = page.getByTestId("my-details");
    await expect(mine).toHaveAttribute("data-given", "no", { timeout: 10_000 });
    await mine.getByLabel("Name").fill("Mei");
    await mine.getByLabel("Phone number").fill(phone());
    await mine.getByTestId("my-details-save").click();
    await expect(mine).toHaveAttribute("data-given", "yes");
    await expect(mine.getByTestId("my-details-shown")).toContainText("Mei");
    await expect(mine.getByTestId("my-details-change")).toHaveText("Change");
  });

  test("an allergen that comes with something added after the tick asks for it again, and paying waits for it (DAN-218)", async ({ page }) => {
    // Beside the menu, where the order can change with the bill on the screen.
    await page.setViewportSize({ width: 1280, height: 900 });
    await fresh(page, "pearl-party", "Pearl Party");
    const sheet = page.getByTestId("dish-chooser");
    const add = async (pudding: boolean) => {
      await page.getByTestId("choose-3").click();
      if (pudding) await sheet.getByTestId("choice-pudding").check();
      await sheet.getByTestId("chooser-add").click();
      await expect(sheet).toBeHidden();
    };
    // Taro Milk Tea: milk, and no eggs.
    await add(false);
    await page.getByTestId("checkout-next").click();
    const check = page.getByTestId("allergen-check");
    const tick = page.getByTestId("allergen-confirm");
    const shown = page.getByTestId("checkout-step");
    await expect(check).toContainText("Milk");
    await expect(check).not.toContainText("Eggs");
    await tick.check();
    // More of the same is nothing new to read.
    await add(false);
    await expect(tick).toBeChecked();
    await page.getByTestId("pay-card").click();
    await expect(shown).toHaveAttribute("data-step", "pay");

    // One with egg pudding, from the menu beside: back to the check, where the tick is asked for again, and why.
    await add(true);
    await expect(shown).toHaveAttribute("data-step", "check");
    await expect(check).toContainText("Eggs");
    await expect(tick).not.toBeChecked();
    await expect(page.getByTestId("confirm-problem")).toHaveText("Your order has changed. Please read this and tick it again.");
    await page.getByTestId("pay-card").click();
    await expect(shown).toHaveAttribute("data-step", "check");
    await expect(page.getByTestId("confirm-problem")).toBeInViewport();
    await expect(page.getByTestId("confirm-problem")).toHaveAttribute("role", "alert");
    await tick.check();
    await expect(page.getByTestId("confirm-problem")).toHaveCount(0);
    await page.getByTestId("pay-card").click();
    await expect(shown).toHaveAttribute("data-step", "pay");
  });

  test("a demo table's old link still reaches Takoyaki Party", async ({ page }) => {
    await page.goto("/?table=5");
    await expect(page).toHaveURL(/\/demo$/);
    await expect(page.getByTestId("shop-hero")).toContainText("Takoyaki Party");
  });
});
