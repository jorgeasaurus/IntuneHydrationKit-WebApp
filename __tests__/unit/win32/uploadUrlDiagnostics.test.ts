import { describe, expect, it } from "vitest";

import { describeUploadUrl } from "@/lib/win32/uploadUrlDiagnostics";

const FAKE_URL =
  "https://fakeacct01.blob.core.windows.net/fakecontainer/fake.intunewin.bin" +
  "?sv=2023-11-03&st=2026-12-08T17:40:00Z&se=2026-12-08T18:40:00Z&sr=b&sp=rw&sig=FAKESIG";

describe("describeUploadUrl", () => {
  it("gives the host, the SAS fields, and the seconds until the SAS expires", () => {
    expect(describeUploadUrl(FAKE_URL, new Date("2026-12-08T17:42:00Z"))).toEqual({
      host: "fakeacct01.blob.core.windows.net",
      sv: "2023-11-03",
      st: "2026-12-08T17:40:00Z",
      se: "2026-12-08T18:40:00Z",
      sp: "rw",
      sasExpiresInSeconds: 3480,
    });
  });

  it("gives a negative expiry for an expired SAS", () => {
    expect(describeUploadUrl(FAKE_URL, new Date("2026-12-08T18:41:00Z")).sasExpiresInSeconds).toBe(-60);
  });

  it("gives no expiry when se does not parse", () => {
    const url = FAKE_URL.replace("se=2026-12-08T18:40:00Z", "se=not-a-date");

    expect(describeUploadUrl(url, new Date("2026-12-08T17:42:00Z"))).toMatchObject({
      se: "not-a-date",
      sasExpiresInSeconds: null,
    });
  });

  it("never gives the signature, the path, or the query", () => {
    const text = JSON.stringify(describeUploadUrl(FAKE_URL, new Date("2026-12-08T17:42:00Z")));

    expect(text).not.toContain("FAKESIG");
    expect(text).not.toContain("sig");
    expect(text).not.toContain("fakecontainer");
    expect(text).not.toContain("?");
  });
});
