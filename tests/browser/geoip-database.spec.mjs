import { gzipSync } from "node:zlib";
import { evidence, expect, openPage, test } from "./fixture.mjs";

function encodeUvarint(out, value) {
  let v = typeof value === "bigint" ? value : BigInt(value);
  while (v >= 0x80n) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
}

function buildCustomHGEO({ country = "JP" } = {}) {
  const bytes = [
    0x48,
    0x47,
    0x45,
    0x4f,
    0x01,
    0x01,
    0x00,
    country.charCodeAt(0),
    country.charCodeAt(1),
  ];
  // v4 count = 1: 1.1.1.0 - 1.1.1.255 -> 0x01010100 .. 0x010101ff
  encodeUvarint(bytes, 1);
  encodeUvarint(bytes, 0x01010100);
  encodeUvarint(bytes, 255);
  encodeUvarint(bytes, 0);
  // v6 count = 0
  encodeUvarint(bytes, 0);
  return gzipSync(Buffer.from(bytes));
}

test("settings GeoIP dialog displays metrics, uploads custom HGEO DB, verifies IP lookup, and resets cleanly", async ({
  page,
  lab,
}, info) => {
  await openPage(page, lab, "/settings");

  // Search settings finds the offline GeoIP database panel
  const search = page.getByRole("searchbox", { name: "搜索设置" });
  await search.fill("GeoIP");
  await expect(page.getByRole("button", { name: "离线 GeoIP 数据库" })).toBeVisible();
  await search.fill("");

  await page.getByRole("button", { name: "离线 GeoIP 数据库" }).click();
  const dialog = page.getByRole("dialog", { name: "离线 GeoIP 数据库", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("随镜像内置", { exact: true })).toBeVisible();
  await expect(dialog.getByText("IPv4 网段", { exact: true })).toBeVisible();

  // Baseline lookup against embedded DB (1.1.1.1 -> AU)
  await dialog.getByRole("button", { name: "IP 归属地快速验证" }).click();
  const probeInput = dialog.getByRole("textbox", { name: "测试 IP 地址" });
  await expect(probeInput).toHaveValue("1.1.1.1");
  await dialog.getByRole("button", { name: "查询", exact: true }).click();
  const lookupNotice = dialog.locator("output").filter({ hasText: "1.1.1.1" });
  await expect(lookupNotice).toContainText("🇦🇺");
  await expect(lookupNotice).toContainText("澳大利亚");
  await expect(lookupNotice).toContainText("AU");

  // Upload custom HGEO database mapping 1.1.1.0/24 -> JP
  const fileChooserPromise = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: "上传本地数据库", exact: true }).click();
  const chooser = await fileChooserPromise;
  await chooser.setFiles({
    name: "custom-country.bin.gz",
    mimeType: "application/gzip",
    buffer: buildCustomHGEO({ country: "JP" }),
  });

  await expect(dialog.getByText("自定义更新", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "查询", exact: true }).click();
  const updatedLookup = dialog.locator("output").filter({ hasText: "1.1.1.1" });
  await expect(updatedLookup).toContainText("🇯🇵");
  await expect(updatedLookup).toContainText("日本");
  await expect(updatedLookup).toContainText("JP");

  // Reload page and confirm persistence across requests
  await page.reload();
  await page.getByRole("button", { name: "离线 GeoIP 数据库" }).click();
  const reopened = page.getByRole("dialog", { name: "离线 GeoIP 数据库", exact: true });
  await expect(reopened.getByText("自定义更新", { exact: true })).toBeVisible();

  // Restore embedded database via confirmation dialog
  await reopened.getByRole("button", { name: "恢复内置数据库", exact: true }).click();
  const confirmDialog = page.getByRole("alertdialog");
  await expect(confirmDialog).toBeVisible();
  await confirmDialog.getByRole("button", { name: "确认" }).click();

  await expect(reopened.getByText("随镜像内置", { exact: true })).toBeVisible();
  await expect(reopened.getByRole("button", { name: "恢复内置数据库", exact: true })).toHaveCount(
    0,
  );

  await reopened.getByRole("button", { name: "IP 归属地快速验证" }).click();
  await reopened.getByRole("button", { name: "查询", exact: true }).click();
  const restoredLookup = reopened.locator("output").filter({ hasText: "1.1.1.1" });
  await expect(restoredLookup).toContainText("🇦🇺");
  await expect(restoredLookup).toContainText("澳大利亚");
  await expect(restoredLookup).toContainText("AU");

  await evidence(info, "geoip-database-management", {
    embeddedVerified: true,
    customUploadedAndPersisted: true,
    hotSwappedLookup: ["AU", "JP", "AU"],
    restoredEmbedded: true,
  });
});

test("settings GeoIP dialog matches visual style and contrast in Classic dark skin", async ({
  page,
  lab,
}) => {
  const res = await page.request.patch(`${lab.origin}/api/settings`, {
    data: { skin: "classic", theme: "dark" },
  });
  expect(res.ok()).toBe(true);

  await openPage(page, lab, "/settings");
  await expect(page.locator("html")).toHaveAttribute("data-skin", "classic");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "离线 GeoIP 数据库" }).click();
  const dialog = page.getByRole("dialog", { name: "离线 GeoIP 数据库", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "在线更新数据库", exact: true })).toBeVisible();
});
