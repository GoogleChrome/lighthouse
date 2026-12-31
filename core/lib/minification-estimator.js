/**
 * @license
 * Copyright 2018 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

// https://www.ecma-international.org/ecma-262/9.0/index.html#sec-punctuators
// eslint-disable-next-line max-len
const PUNCTUATOR_REGEX = /(return|case|else|{|\(|\[|\.\.\.|;|,|<|>|<=|>=|==|!=|===|!==|\+|-|\*|%|\*\*|\+\+|--|<<|>>|>>>|&|\||\^|!|~|&&|\|\||\?|:|=|\+=|-=|\*=|%=|\*\*=|<<=|>>=|>>>=|&=|\|=|\^=|=>|\/|\/=|\})$/;

// Minifiers keep `/*! */` comments and the ones with these tags.
// https://github.com/terser/terser#format-options
// https://esbuild.github.io/api/#legal-comments
const LICENSE_COMMENT_REGEX = /^!|@(license|preserve|copyright)\b/i;

/**
 * Look backwards from `lastTokenEnd` in `content` for an ECMAScript punctuator.
 * This is used to differentiate a RegExp from a divide statement.
 * If a punctuator immediately precedes a lone `/`, the `/` must be the start of a RegExp.
 *
 * @param {string} content
 * @param {number} lastTokenEnd
 */
function hasPunctuatorBefore(content, lastTokenEnd) {
  // The beginning of the content counts too for our purposes.
  // i.e. a script can't start with a divide symbol
  if (lastTokenEnd === 0) return true;

  // Try to grab at least 6 characters so we can check for `return`
  const sliceStart = Math.max(0, lastTokenEnd - 6);
  const precedingCharacters = content.slice(sliceStart, lastTokenEnd);
  // Check if it's a punctuator
  return PUNCTUATOR_REGEX.test(precedingCharacters);
}


/**
 *
 * @param {string} content
 * @param {{singlelineComments: boolean, regex: boolean}} features
 */
function computeTokenLength(content, features) {
  let totalTokenLength = 0;
  let lastTokenEnd = 0;
  let isInSinglelineComment = false;
  let isInMultilineComment = false;
  let isInLicenseComment = false;
  let isInString = false;
  let isInRegex = false;
  let isInRegexCharacterClass = false;
  let stringOpenChar = null;

  /**
   * Acts as stack for brace tracking.
   * @type {('templateBrace'|'normalBrace')[]}
   */
  const templateLiteralDepth = [];

  for (let i = 0; i < content.length; i++) {
    const char = content[i];

    if (isInSinglelineComment) {
      if (char === '\n' || char === '\r') {
        // End the comment when you hit a newline
        isInSinglelineComment = false;
      }
    } else if (isInMultilineComment) {
      // License comments count
      if (isInLicenseComment) totalTokenLength++;

      if (char === '*' && content[i + 1] === '/') {
        // License comments count, account for the '/' character we're skipping over
        if (isInLicenseComment) totalTokenLength++;
        // End the comment when we hit the closing sequence
        isInMultilineComment = false;
        // Skip over the '/' character since we've already processed it
        i++;
      }
    } else if (isInString) {
      // String characters count
      totalTokenLength++;

      if (stringOpenChar === '`' && char === '$' && content[i + 1] === '{') {
        // Start new template literal
        templateLiteralDepth.push('templateBrace');
        isInString = false;
        totalTokenLength++;
        i++;
      } else if (char === '\\') {
        // Skip over any escaped characters
        totalTokenLength++;
        i++;
      } else if (char === stringOpenChar) {
        // End the string when we hit the same stringOpenCharacter
        isInString = false;
        // console.log(i, 'exiting string', stringOpenChar)
      }

      lastTokenEnd = i + 1;
    } else if (isInRegex) {
      // Regex characters count
      totalTokenLength++;

      if (char === '\\') {
        // Skip over any escaped characters
        totalTokenLength++;
        i++;
      } else if (char === '[') {
        // Register that we're entering a character class so we don't leave the regex prematurely
        isInRegexCharacterClass = true;
      } else if (char === ']' && isInRegexCharacterClass) {
        // Register that we're exiting the character class
        isInRegexCharacterClass = false;
      } else if (char === '/' && !isInRegexCharacterClass) {
        // End the string when we hit the regex close character
        isInRegex = false;
        // console.log(i, 'leaving regex', char)
      }

      lastTokenEnd = i + 1;
    } else {
      // We're not in any particular token mode, look for the start of different
      if (char === '/' && content[i + 1] === '*') {
        // Start the multi-line comment
        isInMultilineComment = true;
        // Check if it's a license comment so we know whether to count it
        const comment = content.slice(i + 2, content.indexOf('*/', i + 2));
        isInLicenseComment = LICENSE_COMMENT_REGEX.test(comment);
        // += 2 because we are processing 2 characters, not just 1
        if (isInLicenseComment) totalTokenLength += 2;
        // Skip over the '*' character since we've already processed it
        i++;
      } else if (char === '/' && content[i + 1] === '/' && features.singlelineComments) {
        // Start the single-line comment
        isInSinglelineComment = true;
        isInMultilineComment = false;
        isInLicenseComment = false;
        // Skip over the second '/' character since we've already processed it
        i++;
      } else if (char === '/' && features.regex && hasPunctuatorBefore(content, lastTokenEnd)) {
        // Start the regex
        isInRegex = true;
        // Regex characters count
        totalTokenLength++;
        lastTokenEnd = i + 1;
      } else if (char === '{' && templateLiteralDepth.length) {
        // Start normal code brace if inside a template literal
        templateLiteralDepth.push('normalBrace');
        totalTokenLength++;
        lastTokenEnd = i + 1;
      } else if (char === '}' && templateLiteralDepth.length) {
        // End one template literal if closing brace is for a template literal
        if (templateLiteralDepth[templateLiteralDepth.length - 1] === 'templateBrace') {
          isInString = true;
          stringOpenChar = '`';
        }
        templateLiteralDepth.pop();
        totalTokenLength++;
        lastTokenEnd = i + 1;
      } else if (char === '\\' && i + 1 < content.length) {
        // Skip over any escaped characters, e.g. the quotes in the CSS class `.content-\[\'\'\]`
        totalTokenLength += 2;
        i++;
        lastTokenEnd = i + 1;
      } else if (char === `'` || char === '"' || char === '`') {
        // Start the string
        isInString = true;
        // Save the open character for later so we know when to close it
        stringOpenChar = char;
        // String characters count
        totalTokenLength++;
        lastTokenEnd = i + 1;
      } else if (
        char > ' ' ||
        (char !== ' ' && char !== '\n' && char !== '\r' && char !== '\t')
      ) {
        // All non-whitespace characters count
        totalTokenLength++;
        lastTokenEnd = i + 1;
      }
    }
  }

  // If the content contained unbalanced comments, it's either invalid or we had a parsing error.
  // Report the token length as the entire string so it will be ignored.
  if (isInMultilineComment || isInString) {
    return content.length;
  }

  return totalTokenLength;
}

/**
 * @param {string} content
 */
function computeJSTokenLength(content) {
  return computeTokenLength(content, {singlelineComments: true, regex: true});
}

/**
 * @param {string} content
 */
function computeCSSTokenLength(content) {
  return computeTokenLength(content, {singlelineComments: false, regex: false});
}

export {computeJSTokenLength, computeCSSTokenLength};
