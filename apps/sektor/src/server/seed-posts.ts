/** Starter posts. Plain statements about how this CMS works, safe to keep, edit or delete. */
import type { BlogInput } from "@sektor/core";

export const SEED_POSTS: (Pick<BlogInput, "slug" | "title" | "excerpt" | "body" | "tags"> & { seo: BlogInput["seo"]; daysAgo: number })[] = [
  {
    slug: "why-one-worker",
    title: "Why the whole CMS runs in one Worker",
    excerpt: "The API, the admin, the media library and the public pages share one deployment. Here is what that changes day to day.",
    tags: ["architecture", "cloudflare"],
    daysAgo: 11,
    seo: {
      title: "Why the whole CMS runs in one Worker",
      description: "Sektor serves its API, admin, media and public pages from one Cloudflare Worker. This is what that choice makes simpler, and what it costs.",
    },
    body: `Most content systems are several programs that agree to cooperate. There is an admin application, an API, an image service and a site that reads from all of them. Each part has its own deployment, its own settings and its own way of failing.

Sektor puts those jobs in a single Cloudflare Worker. A request comes in, and the Worker decides what it is. Paths under \`/api\` go to the REST routes. The \`/mcp\` path goes to the agent tools. Paths under \`/media\` stream a file from R2. Everything else is a page, and Astro renders it.

## What gets simpler

**There is one thing to deploy.** The admin and the site always match, because they were built together. You never have to ask which version of the API a page is talking to.

**There is one log to read.** When a page fails, the error and the request that caused it are in the same place.

**Pages read content directly.** Rendering a page does not make an HTTP request to an API. The page calls a function in the same Worker, and that function reads the database. A published page needs two or three database statements in total.

## Where the data lives

Text, settings and history are rows in a D1 database. Uploaded files are objects in an R2 bucket. A small KV store holds a cached summary for agents, and nothing in it is needed to rebuild the site. All three belong to your own Cloudflare account.

That split also decides what you need to back up. If you have the database and the bucket, you have the site.

## What it costs

One Worker means one set of limits. On the free plan a request may run 50 database statements, so Sektor writes related changes in batches and keeps the setup of a new site below that number. Password hashing is also tuned to what Workers allows.

It also means you cannot scale the admin separately from the site. For the sites this CMS is meant for, that has not been a useful thing to want.

## When to choose something else

If several teams need to publish to many different front ends, a separate content API is a better shape. Sektor is for a site that wants its content, its admin and its pages in one place. You can read more on the [about page](/about), or see [what hosting costs](/pricing).

## Try it on your own machine

The same Worker runs locally with a local database and a local bucket. Open the admin, change a headline and reload the page. Nothing leaves your computer until you deploy.`,
  },
  {
    slug: "fields-become-forms",
    title: "How a field declaration becomes a form",
    excerpt: "Each section lists its fields once. The admin form, the checks and the page all read that same list.",
    tags: ["content model", "guide"],
    daysAgo: 6,
    seo: {
      title: "How a field declaration becomes a form",
      description: "Every section in Sektor lists its fields once in sektor.schema.json. The admin form, the publishing checks and the page all read the same list.",
    },
    body: `Every section on a Sektor site is described in a file called \`sektor.schema.json\`. The description is short. It gives the section a name, an icon and a list of fields. Each field has a key, a label and a type.

Here is a field from the hero section:

\`\`\`json
{ "key": "headline", "label": "Headline", "type": "text", "required": true, "min": 4, "max": 90 }
\`\`\`

That one line does three jobs.

## It draws the form

The admin reads the list and shows an input for each field. A \`text\` field becomes a single line. A \`markdown\` field becomes an editor. A \`media\` field opens the media library, and a \`color\` field shows a picker with a contrast reading beside it. Lists and groups can hold other fields, so a pricing plan with its own feature list needs no special code.

## It checks the content

The same limits apply wherever a change comes from. If a headline is longer than 90 characters, the publishing check points at that field and says by how much. A draft may be unfinished, because writing is like that. A published page may not.

Some problems are refused straight away, even in a draft. A link field accepts site paths, web addresses, email and phone links. It does not accept script links.

## It feeds the page

The page component receives exactly the fields that were declared. There is no second list to keep in step, so a field cannot exist on the page and be missing from the form.

## Facts save you from repeating yourself

Some values appear in many places, such as a version number or a phone number. Store these as facts. Write \`{{facts.version}}\` inside any text, or link a whole field to a fact, and the current value is filled in when the page is served. Change the fact once and every page that uses it changes too. The settings screen lists those pages before you save.

## Adding a section of your own

1. Add an entry to the \`sections\` list in the schema file.
2. Write the Astro component that displays it.
3. Run \`sektor validate\` to check the file.
4. Deploy, or use \`sektor sync\` to send the new schema to a running site.

Syncing adds new pages and updates section fields. It does not delete pages, and it does not replace text that someone has edited.

## When content is not a page

A list of products or team members is better as a module. Modules use the same field types, but each entry is a record. You can create one from the admin without touching any code.`,
  },
  {
    slug: "agent-edits-you-can-undo",
    title: "Agent edits you can check and undo",
    excerpt: "Agents get five tools, the same publishing checks as people, and a record of how to reverse each change.",
    tags: ["agents", "mcp"],
    daysAgo: 2,
    seo: {
      title: "Agent edits you can check and undo",
      description: "Sektor gives AI agents five tools, the same publishing checks that people get, and a stored way to reverse every content change they make.",
    },
    body: `An AI agent can be a useful editor. It can also change the wrong thing quickly. Sektor is built so that an agent's work is easy to check and easy to take back.

## Five tools

Agents connect to the \`/mcp\` address with a token that you create in the admin. They see five tools.

- \`site_brief\` returns a short summary of the site.
- \`cms_read\` reads one page, post, record or setting.
- \`cms_patch\` changes content.
- \`cms_verify\` runs the publishing checks.
- \`cms_memory\` holds decisions, facts, branches and history.

Every tool definition takes up room in the agent's context before any work begins. A short list leaves more of that room for your content. The site summary is capped at 380 tokens for the same reason.

## Small changes instead of whole pages

To change a headline, an agent sends only the headline. The format is JSON Patch, a published standard that describes edits as a list of small steps. The agent also sends the revision number it read. If a person saved the page in the meantime, the numbers no longer match and the edit is refused. Nobody's work is overwritten by accident.

An agent can ask for a dry run first. The answer shows what would change and how the page would score, and nothing is saved.

## The same rules as everyone else

Agent edits go through the checks that the admin uses. Missing image descriptions, unreadable color pairs and unsafe links block publishing for an agent exactly as they do for a person.

## Taking a change back

Each agent edit is saved with the steps that reverse it. Rolling back applies those steps to the page as it is now. If someone has since edited the same field, Sektor says so and leaves the page alone. Edits to other parts of the page are kept.

## Larger changes on a branch

For a bigger rewrite, open a branch. The agent works on a copy of the pages, and you get a signed preview link to read it. Merging compares three versions: the one the branch started from, the branch and the current draft. Edits to different fields are combined. If both sides changed the same field, you choose which to keep.

## What is recorded

The activity log stores who acted, what they changed and which fields were involved. It does not store the text itself, email addresses or IP addresses.

You can read how the rest of the system fits together in [the post about running in one Worker](/blog/why-one-worker).`,
  },
];
