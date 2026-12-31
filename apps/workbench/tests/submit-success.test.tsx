// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { SubmitSuccessToast } from "../src/app/SubmitSuccessToast";

afterEach(cleanup);

it("shows explicit practice submission success with next and feedback entries", () => {
  const calls: string[] = [];
  const { container } = render(
    <SubmitSuccessToast
      title="练习已提交"
      number={2}
      created="2026-12-30T05:19:00.000Z"
      allDone={false}
      teaching
      hasNext
      onNext={() => calls.push("next")}
      onFeedback={() => calls.push("feedback")}
      onBack={() => calls.push("back")}
      onDismiss={() => calls.push("dismiss")}
    />,
  );
  expect(container.textContent).toContain("练习已提交");
  expect(container.textContent).toContain("第 2 次提交");
  fireEvent.click(screen.getByRole("button", { name: "下一份" }));
  fireEvent.click(screen.getByRole("button", { name: "查看反馈" }));
  fireEvent.click(screen.getByRole("button", { name: "返回任务" }));
  fireEvent.click(screen.getByRole("button", { name: "关闭提交成功提示" }));
  expect(calls).toEqual(["next", "feedback", "back", "dismiss"]);
});

it("clearly states when all research submissions are complete", () => {
  const { container } = render(
    <SubmitSuccessToast
      title="标注版本已提交"
      number={1}
      allDone
      teaching={false}
      hasNext={false}
      onBack={() => undefined}
      onDismiss={() => undefined}
    />,
  );
  expect(container.textContent).toContain("标注版本已提交");
  expect(container.textContent).toContain("本任务已全部提交");
  expect(screen.queryByRole("button", { name: "查看反馈" })).toBeNull();
  expect(screen.queryByRole("button", { name: "下一份" })).toBeNull();
});
