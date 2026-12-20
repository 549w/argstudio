import { test, expect, vi, afterEach } from "vitest";
import { critique } from "../apps/server/src/ai.ts";
import { digest, type Doc } from "../apps/server/src/db.ts";
import example from "../packages/contracts/examples/labor.json";
const d = example as unknown as Doc;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
test("model adapter gates every request and rejects references outside student work", async () => {
  const fake = vi.fn(async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    expect(JSON.parse(body.messages[1].content).work.metadata).toBeUndefined();
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              comments: [{ target: "missing", text: "bad" }],
            }),
          },
        },
      ],
    });
  });
  vi.stubGlobal("fetch", fake);
  vi.stubEnv("AI_ENABLED", "true");
  vi.stubEnv("AI_URL", "https://example.invalid/mock");
  vi.stubEnv("AI_MODEL", "test");
  vi.stubEnv("AI_API_KEY", "unused");
  vi.stubEnv("AI_PAUSE_FILE", "");
  vi.stubEnv("AI_APPROVED_SHA256", "");
  await expect(critique(d, d)).rejects.toMatchObject({ status: 403 });
  expect(fake).not.toHaveBeenCalled();
  vi.stubEnv("AI_APPROVED_SHA256", digest(d.source.text));
  const unapproved = {
    ...d,
    source: { ...d.source, text: "unapproved answer" },
  };
  await expect(critique(d, unapproved)).rejects.toMatchObject({ status: 403 });
  expect(fake).not.toHaveBeenCalled();
  await expect(critique(d, d)).rejects.toMatchObject({
    code: "PROVIDER_UNAVAILABLE",
  });
  fake.mockResolvedValueOnce(
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              comments: [{ target: "r201", text: "ok" }],
            }),
          },
        },
      ],
    }),
  );
  expect((await critique(d, d)).comments[0]?.target).toBe("r201");
  vi.stubEnv("AI_ENABLED", "false");
  await expect(critique(d, d)).rejects.toMatchObject({ code: "AI_PAUSED" });
  expect(fake).toHaveBeenCalledTimes(2);
});
