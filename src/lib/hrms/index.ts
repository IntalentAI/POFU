import { bambooHr } from "./bamboohr";
import { hibob } from "./hibob";
import { keka } from "./keka";
import type { Fetch, HrmsConnector, HrmsCredentials, HrmsProvider, HrmsSettings } from "./types";

export * from "./types";

export function createConnector(provider: HrmsProvider, settings: HrmsSettings, creds: HrmsCredentials, fetchImpl?: Fetch): HrmsConnector {
  switch (provider) {
    case "bamboohr": return bambooHr(settings, creds, fetchImpl);
    case "keka": return keka(settings, creds, fetchImpl);
    case "hibob": return hibob(settings, creds, fetchImpl);
  }
}
