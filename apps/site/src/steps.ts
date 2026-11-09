/** The dashboard's setup checklist. Each step links to the section of the docs that explains it. */
export const SETUP_STEPS = [
  { id: "install", title: "Scaffold and install", detail: "Run init, then add the packages it lists.", doc: "/docs/quickstart#scaffold-and-install" },
  { id: "keys", title: "Add your keys", detail: "Put these keys in your environment. The secret stays on your server.", doc: "/docs/quickstart#add-your-keys" },
  { id: "contract", title: "Draft the contract", detail: "Draft from your schema, then describe units and business terms.", doc: "/docs/quickstart#draft-the-contract" },
  { id: "token", title: "Add the token route", detail: "Mint short-lived session tokens for your signed-in users.", doc: "/docs/quickstart#add-the-token-route" },
  { id: "slot", title: "Add the provider and a slot", detail: "Choose where generated views may appear.", doc: "/docs/quickstart#add-the-provider-and-a-slot" },
  {
    id: "review",
    title: "Read and sign the review sheet",
    detail: "A named person signs off on what the contract exposes.",
    doc: "/docs/quickstart#read-and-sign-the-review-sheet",
  },
  { id: "push", title: "Push the contract", detail: "Publish names and schemas. No records are sent.", doc: "/docs/quickstart#push-the-contract" },
] as const;
