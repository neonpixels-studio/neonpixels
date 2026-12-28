// Reads a page's HTML to tell whether Netlify's form detection processed the
// contact form: it strips the data-netlify attributes from a form it
// registered, so one still present means submissions will fail. Hand-rolled
// because checkLiveSite.ts may only use Node built-ins.

const FORM_NAME = "contact";
const FORM_NAME_INPUT = "form-name";
const DETECTION_ATTRIBUTE = "data-netlify";

// Quoted values may contain ">", so they are consumed whole.
const ATTRIBUTES = `(?:[^>"']|"[^"]*"|'[^']*')*`;
// One alternation, scanned left to right: comments and raw-text elements are
// matched first and yield no tag, so markup quoted inside them is ignored.
const TOKEN_PATTERN = new RegExp(
  `<!--[\\s\\S]*?-->|<(script|style|template|textarea)(?=[\\s/>])${ATTRIBUTES}>[\\s\\S]*?</\\1\\s*>|<(/?)([a-z][^\\s/>]*)(${ATTRIBUTES})>`,
  "gi",
);
const ATTRIBUTE_PATTERN =
  /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

type Tag = {
  name: string;
  isClosing: boolean;
  attributes: Map<string, string>;
};

function parseAttributes(source: string) {
  const attributes = new Map<string, string>();
  for (const match of source.matchAll(ATTRIBUTE_PATTERN)) {
    const [, rawName, doubleQuoted, singleQuoted, unquoted] = match;
    const name = rawName.toLowerCase();
    // As in browsers, the first of two same-named attributes wins.
    if (attributes.has(name)) {
      continue;
    }
    attributes.set(name, doubleQuoted ?? singleQuoted ?? unquoted ?? "");
  }
  return attributes;
}

function parseTags(html: string): Tag[] {
  return [...html.matchAll(TOKEN_PATTERN)]
    .filter((match) => match[3])
    .map(([, , slash, name, attributeSource]) => ({
      name: name.toLowerCase(),
      isClosing: slash === "/",
      attributes: parseAttributes(attributeSource),
    }));
}

function isContactForm({ name, isClosing, attributes }: Tag) {
  return !isClosing && name === "form" && attributes.get("name") === FORM_NAME;
}

function isFormNameInput({ name, attributes }: Tag) {
  return (
    name === "input" &&
    attributes.get("type")?.toLowerCase() === "hidden" &&
    attributes.get("name") === FORM_NAME_INPUT &&
    attributes.get("value") === FORM_NAME
  );
}

// The tags between a form's start tag and its end tag.
function tagsInside(tags: Tag[], formIndex: number) {
  const rest = tags.slice(formIndex + 1);
  const end = rest.findIndex((tag) => tag.isClosing && tag.name === "form");
  return end === -1 ? rest : rest.slice(0, end);
}

// Returns what is wrong with the page's contact form, or null when it passes.
export function describeContactFormFailure(html: string) {
  const tags = parseTags(html);
  const formIndex = tags.findIndex(isContactForm);
  if (formIndex === -1) {
    return `no form named ${FORM_NAME}`;
  }
  if (!tagsInside(tags, formIndex).some(isFormNameInput)) {
    return `the ${FORM_NAME} form has no hidden ${FORM_NAME_INPUT} input with value ${FORM_NAME}`;
  }
  if (tags.some((tag) => tag.attributes.has(DETECTION_ATTRIBUTE))) {
    return `a ${DETECTION_ATTRIBUTE} attribute is still present, so Netlify did not process the form`;
  }
  return null;
}
