# Third-party notices

## Basis Universal transcoder

`hosts/web/src/vendor/basis/basis_transcoder.js` and `basis_transcoder.wasm`, used to transcode KTX2 textures.

- Source: <https://github.com/BinomialLLC/basis_universal>, tag `v2_50`, directory `webgl/transcoder/build`.
- Copyright © 2016–2026 Binomial LLC. Apache License 2.0, in `hosts/web/src/vendor/basis/LICENSE`.
- Changed: the CommonJS/AMD export at the end of `basis_transcoder.js` is replaced by an ES module export,
  with a comment saying so at the top. The `.wasm` is unchanged.

The transcoder includes the decoder of [Zstandard](https://github.com/facebook/zstd), BSD 3-Clause License:

> Copyright (c) Meta Platforms, Inc. and affiliates. All rights reserved.
>
> Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
> following conditions are met:
>
> - Redistributions of source code must retain the above copyright notice, this list of conditions and the
>   following disclaimer.
> - Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the
>   following disclaimer in the documentation and/or other materials provided with the distribution.
> - Neither the name Facebook, nor Meta, nor the names of its contributors may be used to endorse or promote
>   products derived from this software without specific prior written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED
> WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A
> PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY
> DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
> PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
> CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR
> OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH
> DAMAGE.

## meshoptimizer

The `meshoptimizer` npm package (MIT, © Arseny Kapoulkine) is a dependency of `hosts/web`, whose build includes
its decoder, and of the asset tools in `tools/`.

## AgX tone curve

`hosts/web/src/tone.ts` holds a TypeScript version of Benjamin Wrensch's minimal AgX implementation
(<https://iolite-engine.com/blog_posts/minimal_agx_implementation>):

> MIT License
>
> Copyright (c) 2024 Missing Deadlines (Benjamin Wrensch)
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in
> all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

## Showcase textures

`examples/showcase/page/public/assets/ground/` and `bridge/` beside it hold textures, and the models in
`props/` and `units/` embed textures baked from material scans, all from Poly Haven (<https://polyhaven.com>),
released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The showcase's
[README](examples/showcase/README.md) lists each source material. They are not part of the engine package.

## UI fonts

`hosts/web/src/fonts/` holds Latin-subset WOFF2 fonts used by the engine HUD and the showcase page,
packaged from Fontsource:

- **Barlow Condensed** (`barlow-condensed-latin-600-normal.woff2`) — Copyright 2017 The Barlow Project
  Authors (<https://github.com/jpt/barlow>). SIL Open Font License 1.1, in
  `hosts/web/src/fonts/LICENSE-barlow-condensed.txt`.
- **IBM Plex Sans** (`ibm-plex-sans-latin-400-normal.woff2`, `ibm-plex-sans-latin-500-normal.woff2`) and
  **IBM Plex Mono** (`ibm-plex-mono-latin-400-normal.woff2`, `ibm-plex-mono-latin-500-normal.woff2`) —
  Copyright © 2017 IBM Corp. with Reserved Font Name "Plex" (<https://github.com/IBM/plex>).
  SIL Open Font License 1.1, in `hosts/web/src/fonts/LICENSE-ibm-plex.txt`.
