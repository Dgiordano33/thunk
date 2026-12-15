import { test, expect } from "@playwright/test";
import { newWorkspace } from "./workspace";

test("a filed Relay remains reachable from its Effort", async ({
  page,
  request,
}) => {
  const ws = await newWorkspace(request, {});
  const text = "Audit routing " + Date.now();
  const res = await request.post("/api/e2e/session", {
    data: {
      workspaceId: ws.id,
      events: [],
      relay: { text, answer: "Follow up with Sales" },
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const { relayId } = await res.json();
  const title = "Improve routing " + Date.now();
  await page.goto("/inbox/efforts");
  await page.getByLabel("New Effort", { exact: true }).fill(title);
  await page.getByRole("button", { name: "Add Effort", exact: true }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  const url = page.url();
  await page.getByLabel("Link existing Relay").selectOption(relayId);
  await page
    .getByRole("link", { name: new RegExp(text) })
    .first()
    .click();
  await page.getByRole("button", { name: "Close conversation" }).click();
  await expect(
    page.getByRole("button", { name: "Reopen conversation" }),
  ).toBeVisible();
  await page.goto("/inbox/relays");
  await page.getByLabel("Search history").fill(text);
  await page.getByRole("link", { name: new RegExp(text) }).click();
  await expect(
    page.getByRole("link", { name: "Audit workspace" }),
  ).toHaveAttribute("href", "/w/" + ws.id);
  await page.getByRole("link", { name: title, exact: true }).first().click();
  await expect(page).toHaveURL(url);
  await expect(page.getByText("Follow up with Sales").first()).toBeVisible();
});
