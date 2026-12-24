// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const { document, window } = globalThis;

it("centers document card actions without changing row content alignment", () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(
    resolve("apps/workbench/src/style.css"),
    "utf8",
  );
  document.head.append(style);
  const row = document.createElement("div");
  row.className = "resource-row doc-row";
  row.innerHTML = `
    <span class="resource-icon"></span>
    <button class="resource-title">
      <strong>一个会换行的较长文书标题用于验证卡片高度变化</strong>
      <small class="doc-meta"><span>更新于刚刚</span><span>3 命题</span></small>
    </button>
    <div class="row-actions">
      <button class="icon-btn row-menu-btn">…</button>
    </div>
  `;
  document.body.append(row);

  const actions = row.querySelector(".row-actions");
  const button = row.querySelector(".row-menu-btn");
  expect(window.getComputedStyle(row).alignItems).toBe("flex-start");
  expect(window.getComputedStyle(actions).alignSelf).toBe("center");
  expect(window.getComputedStyle(button).width).toBe("28px");
  expect(window.getComputedStyle(button).height).toBe("28px");
  row.remove();
  style.remove();
});
