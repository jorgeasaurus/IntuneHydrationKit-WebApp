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
      sasParams: "se,sig,sp,sr,st,sv",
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
    expect(text).not.toContain("sig=");
    expect(text).not.toContain("fakecontainer");
    expect(text).not.toContain("?");
  });

  it("lists the SAS parameter names sorted and without values", () => {
    const url = "https://fakeacct01.blob.core.windows.net/fakecontainer/fake.bin?sv=2026-06-06&si=fakepolicy&sr=b&sig=FAKESIG&sv=again";

    const diagnostics = describeUploadUrl(url);

    expect(diagnostics.sasParams).toBe("si,sig,sr,sv");
    expect(JSON.stringify(diagnostics)).not.toContain("fakepolicy");
  });

  it("drops a parameter name that is not a short lower-case word, so a valueless token cannot leak", () => {
    const url = "https://fakeacct01.blob.core.windows.net/c/fake.bin?sv=2026-06-06&sig=FAKESIG&SECRETTOKENVALUE&x-ms-1=a";

    expect(describeUploadUrl(url).sasParams).toBe("sig,sv");
  });

  it("gives no parameter names when the URL does not parse", () => {
    expect(describeUploadUrl("not a url").sasParams).toBe("");
  });
});
