import { describe, expect, it } from "vitest";
import { cleanPolicyRecursively } from "@/lib/hydration/cleaners";

describe("cleanPolicyRecursively", () => {
  it("keeps *@odata.bind and @odata.type at nested object and array depth while removing other OData and action keys", () => {
    const input = {
      "@odata.context": "https://graph.microsoft.com/beta/$metadata#deviceManagement/groupPolicyConfigurations/$entity",
      "@odata.type": "#microsoft.graph.groupPolicyConfiguration",
      "@odata.id": "deviceManagement/groupPolicyConfigurations('cfg-1')",
      "@odata.editLink": "deviceManagement/groupPolicyConfigurations('cfg-1')",
      "createdDateTime@odata.type": "#DateTimeOffset",
      createdDateTime: "2025-01-01T00:00:00Z",
      "assignments@odata.navigationLink": "https://graph.microsoft.com/beta/deviceManagement/groupPolicyConfigurations('cfg-1')/assignments",
      "#microsoft.graph.assign": { target: "https://graph.microsoft.com/beta/assign" },
      "#microsoft.graph.updateDefinitionValues": { target: "https://graph.microsoft.com/beta/update" },
      id: "cfg-1",
      displayName: "VS Code UpdateMode",
      "owners@odata.bind": [
        "https://graph.microsoft.com/v1.0/servicePrincipals/sp-1",
        "https://graph.microsoft.com/v1.0/servicePrincipals/sp-2",
      ],
      definitionValues: [
        {
          enabled: true,
          "definition@odata.bind":
            "https://graph.microsoft.com/beta/deviceManagement/groupPolicyDefinitions('def-1')",
          "definition@odata.navigationLink": "https://graph.microsoft.com/beta/drop-me",
          "#Definition_Id": "def-1",
          presentationValues: [
            {
              "@odata.type": "#microsoft.graph.groupPolicyPresentationValueText",
              value: "default",
              "presentation@odata.bind":
                "https://graph.microsoft.com/beta/deviceManagement/groupPolicyDefinitions('def-1')/presentations('pres-1')",
              "presentation@odata.associationLink": "https://graph.microsoft.com/beta/drop-link",
              "#microsoft.graph.reset": { target: "https://graph.microsoft.com/beta/reset" },
            },
          ],
        },
      ],
    };

    expect(cleanPolicyRecursively(input)).toEqual({
      "@odata.type": "#microsoft.graph.groupPolicyConfiguration",
      displayName: "VS Code UpdateMode",
      "owners@odata.bind": [
        "https://graph.microsoft.com/v1.0/servicePrincipals/sp-1",
        "https://graph.microsoft.com/v1.0/servicePrincipals/sp-2",
      ],
      definitionValues: [
        {
          enabled: true,
          "definition@odata.bind":
            "https://graph.microsoft.com/beta/deviceManagement/groupPolicyDefinitions('def-1')",
          presentationValues: [
            {
              "@odata.type": "#microsoft.graph.groupPolicyPresentationValueText",
              value: "default",
              "presentation@odata.bind":
                "https://graph.microsoft.com/beta/deviceManagement/groupPolicyDefinitions('def-1')/presentations('pres-1')",
            },
          ],
        },
      ],
    });
  });
});
