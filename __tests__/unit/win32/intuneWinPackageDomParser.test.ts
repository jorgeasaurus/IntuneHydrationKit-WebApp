// @vitest-environment node
/** Outside a browser the package reader takes DOMParser from globalThis, where a script can install one. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { readIntuneWinPackage } from "@/lib/win32/intuneWinPackage";
import { JsdomDOMParser } from "../../helpers/jsdomDomParser";

const sevenZipPackage = () =>
  new Uint8Array(readFileSync(path.join(process.cwd(), "public/win32-apps/7-zip.intunewin"))).buffer;

describe("readIntuneWinPackage in Node", () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "DOMParser");
  });

  it("fails with a clear error when no DOMParser is installed", async () => {
    expect("DOMParser" in globalThis).toBe(false);

    await expect(readIntuneWinPackage(sevenZipPackage())).rejects.toThrow(/needs DOMParser/);
  });

  it("reads a shipped package with the DOMParser installed on globalThis", async () => {
    Object.assign(globalThis, { DOMParser: JsdomDOMParser });

    const packageFile = await readIntuneWinPackage(sevenZipPackage());

    expect(packageFile).toMatchObject({
      encryptedContentName: "IntunePackage.intunewin",
      setupFile: "Install-WinGetPackage.ps1",
      encryptionInfo: { profileIdentifier: "ProfileVersion1", fileDigestAlgorithm: "SHA256" },
    });
    expect(packageFile.unencryptedContentSize).toBeGreaterThan(0);
    expect(packageFile.encryptedContent.size).toBeGreaterThan(0);
  });
});
