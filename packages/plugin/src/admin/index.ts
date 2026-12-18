/**
 * Admin entry (`admin.entry: "@sektor/plugin/admin"`). Bundled ONLY into EmDash's
 * isolated `/_emdash/admin` app — never into public visitor pages.
 */
import adminSite from "virtual:sektor/admin";

import { assertAdminConfig } from "../site-config.js";
import { createMissionControlPage } from "./MissionControlPage.js";
import { createSectionComposer } from "./SectionComposer.js";

const config = assertAdminConfig(adminSite);

export const fields = {
	"section-composer": createSectionComposer(config),
};

export const pages = {
	"/health": createMissionControlPage(config),
};
