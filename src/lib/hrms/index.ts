import { bambooHr } from "./bamboohr";
import { hibob } from "./hibob";
import { keka } from "./keka";
import { peoplestrong } from "./peoplestrong";
import { personio } from "./personio";
import { zohoPeople } from "./zoho-people";
import type { Fetch, HrmsConnector, HrmsCredentials, HrmsProvider, HrmsSettings } from "./types";

export * from "./types";

export function createConnector(provider: HrmsProvider, settings: HrmsSettings, creds: HrmsCredentials, fetchImpl?: Fetch): HrmsConnector {
  switch (provider) {
    case "bamboohr": return bambooHr(settings, creds, fetchImpl);
    case "keka": return keka(settings, creds, fetchImpl);
    case "hibob": return hibob(settings, creds, fetchImpl);
    case "zoho_people": return zohoPeople(settings, creds, fetchImpl);
    case "personio": return personio(settings, creds, fetchImpl);
    case "peoplestrong": return peoplestrong(settings, creds, fetchImpl);
  }
}
