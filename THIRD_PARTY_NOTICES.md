# Third-party notices

## Cra

In `mods/local/SafariStreaming.m`, the list of streaming services, which cookies go along to Safari's engine and how a
refused license is recognized follow Cra (https://github.com/crabrowser/cra; `ProtectedMedia.swift` and
`ProtectedVideos.swift`), licensed under MIT:

> MIT License
>
> Copyright (c) 2026 Victor Kildahl
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
> rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
> persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
> Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
> WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
> COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
> OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Playwright

`tools/playwright-parts.ts` takes the script that Playwright runs in pages, its way of preparing a page for a picture and
its tables of keys out of the `playwright-core` package, and puts them in the arcmod command inside ArcMod.
`tools/page-kit.js` calls that script, and `tools/page-driver.ts` follows how Playwright drives Chromium. Playwright
(https://github.com/microsoft/playwright) is licensed under the Apache License 2.0
(https://www.apache.org/licenses/LICENSE-2.0). Its notice:

> Playwright
> Copyright (c) Microsoft Corporation
>
> This software contains code derived from the Puppeteer project (https://github.com/puppeteer/puppeteer),
> available under the Apache 2.0 license (https://github.com/puppeteer/puppeteer/blob/master/LICENSE).

## scriptc

The arcmod command inside ArcMod is compiled with scriptc (https://github.com/vercel-labs/scriptc), and its runtime is
part of the program. Both are licensed under the Apache License 2.0. The runtime contains other projects' code, among
them QuickJS-ng, ICU, Ryu and parts of V8.

ArcMod.app has the full license texts of both, and of what they contain, in `Contents/Resources/arcmod-licenses`.
