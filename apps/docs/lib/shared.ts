export const appName = "apiLens";
export const siteUrl = "https://docs.apilens.ai";

/** Docs are served from the site root, so page URLs match the old Mintlify site. */
export const docsRoute = "/";

export const gitConfig = {
  user: "dharmik136",
  repo: "apilens",
  branch: "main-sandbox",
  contentDir: "apps/docs/content",
};

export const links = {
  website: "https://apilens.ai",
  install: "/self-host/install",
  github: `https://github.com/${gitConfig.user}/${gitConfig.repo}/tree/${gitConfig.branch}`,
};
