// Links to pages outside the dashboard. Terms, privacy, support and contact pages belong to whoever
// runs the install, so the sign-in pages show each one only when it is set, at build time, with
// APILENS_LINKS_TERMS, APILENS_LINKS_PRIVACY, APILENS_LINKS_HELP or APILENS_LINKS_CONTACT.
// APILENS_LINKS_DOCS replaces the docs site. next.config.ts passes them to the client bundle.

export interface PublicLinks {
  terms?: string;
  privacy?: string;
  help?: string;
  contact?: string;
  docs: string;
}

const set = (value: string | undefined) => value?.trim() || undefined;

// Each variable is read with a literal `process.env.X` so Next inlines it into client components.
export const LINKS: PublicLinks = {
  terms: set(process.env.APILENS_LINKS_TERMS),
  privacy: set(process.env.APILENS_LINKS_PRIVACY),
  help: set(process.env.APILENS_LINKS_HELP),
  contact: set(process.env.APILENS_LINKS_CONTACT),
  docs: set(process.env.APILENS_LINKS_DOCS) ?? "https://apilens.ai/docs",
};

export interface NamedLink {
  label: string;
  href: string;
}

const named = (all: { label: string; href?: string }[]) => all.filter((l): l is NamedLink => l.href !== undefined);

/** The auth top bar's links: the ones this install has set. */
export function authLinks(links: PublicLinks = LINKS): NamedLink[] {
  return named([
    { label: "Terms", href: links.terms },
    { label: "Privacy", href: links.privacy },
    { label: "Support", href: links.help },
    { label: "Contact", href: links.contact },
  ]);
}

/** What a new account agrees to: the documents this install has set, or nothing. */
export function agreementLinks(links: PublicLinks = LINKS): NamedLink[] {
  return named([
    { label: "Terms", href: links.terms },
    { label: "Privacy Policy", href: links.privacy },
  ]);
}

/** Anchor props for a public link: external URLs open in a new tab without a referrer. */
export function extLink(href: string) {
  return /^https?:\/\//i.test(href) ? { href, target: "_blank", rel: "noreferrer" } : { href };
}
