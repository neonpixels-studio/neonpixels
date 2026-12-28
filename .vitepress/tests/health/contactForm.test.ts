import { describe, it, expect } from "vitest";

import { describeContactFormFailure } from "../../health/contactForm";

const NO_FORM = "no form named contact";
const NO_INPUT =
  "the contact form has no hidden form-name input with value contact";
const UNPROCESSED =
  "a data-netlify attribute is still present, so Netlify did not process the form";
const INPUT = `<input type="hidden" name="form-name" value="contact">`;

function page(form: string) {
  return `<!doctype html><html><body><div>${form}</div></body></html>`;
}

describe("describeContactFormFailure", () => {
  it.each([
    [
      "single quotes",
      `<form class='flex' method='POST' name='contact'><input type='hidden' name='form-name' value='contact'></form>`,
    ],
    ["double quotes", `<form method="POST" name="contact">${INPUT}</form>`],
    [
      "no quotes",
      `<form name=contact method=POST><input type=hidden name=form-name value=contact></form>`,
    ],
    [
      "any order, case and spacing",
      `<FORM Name = 'contact'\n method="POST"><INPUT value="contact"\n name='form-name' type=HIDDEN /></FORM>`,
    ],
    [
      "a > inside a quoted attribute",
      `<form title="a > b" name="contact">${INPUT}</form>`,
    ],
    [
      "data-netlify only as text, in a comment or in a script",
      `<p>data-netlify="true"</p><!-- <form data-netlify="true"> --><script>"<form data-netlify>"</script><form name="contact">${INPUT}</form>`,
    ],
  ])("passes a processed form: %s", (_case, form) => {
    expect(describeContactFormFailure(page(form))).toBeNull();
  });

  it.each([
    ["no form at all", "<p>contact</p>"],
    ["another form", `<form name="newsletter">${INPUT}</form>`],
    ["a data-name lookalike", `<form data-name="contact">${INPUT}</form>`],
    ["a commented-out form", `<!-- <form name="contact">${INPUT}</form> -->`],
    [
      "a form inside a script",
      `<script><form name="contact">${INPUT}</form></script>`,
    ],
    [
      "a duplicate name attribute, where the first wins",
      `<form name="other" name="contact">${INPUT}</form>`,
    ],
    [
      "a form inside a template",
      `<template><form name="contact">${INPUT}</form></template>`,
    ],
    [
      "a form inside a textarea",
      `<textarea><form name="contact">${INPUT}</form></textarea>`,
    ],
    [
      "a form inside a style",
      `<style><form name="contact">${INPUT}</form></style>`,
    ],
  ])("fails without the form: %s", (_case, form) => {
    expect(describeContactFormFailure(page(form))).toBe(NO_FORM);
  });

  it.each([
    ["no input", ""],
    ["the input after the form", `</form>${INPUT}<form>`],
    ["a visible input", `<input name="form-name" value="contact">`],
    ["another value", `<input type="hidden" name="form-name" value="other">`],
    ["another name", `<input type="hidden" name="name" value="contact">`],
  ])("fails without the form-name input: %s", (_case, inner) => {
    const form = `<form name="contact">${inner}</form>`;
    expect(describeContactFormFailure(page(form))).toBe(NO_INPUT);
  });

  it.each([
    ["double quotes", `data-netlify="true"`],
    ["single quotes", `data-netlify='true'`],
    ["no quotes", `data-netlify=true`],
    ["no value", `data-netlify`],
  ])("fails an unprocessed form: %s", (_case, attribute) => {
    const form = `<form ${attribute} name="contact">${INPUT}</form>`;
    expect(describeContactFormFailure(page(form))).toBe(UNPROCESSED);
  });

  it("fails when another element still has data-netlify", () => {
    const form = `<form name="contact">${INPUT}</form><form data-netlify="true" name="other"></form>`;
    expect(describeContactFormFailure(page(form))).toBe(UNPROCESSED);
  });
});
