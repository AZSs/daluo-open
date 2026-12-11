# cosmokit

[![Codecov](https://img.shields.io/codecov/c/github/shigma/cosmokit?style=flat-square)](https://codecov.io/gh/shigma/cosmokit)
[![npm](https://img.shields.io/npm/v/cosmokit?style=flat-square)](https://www.npmjs.com/package/cosmokit)

A collection of common utilities.

## Usage

### Node.js

```sh
npm install cosmokit
```

```ts
import cosmokit from 'cosmokit'
``` 

### Deno

```ts
import cosmokit from 'npm:cosmokit@latest'
```

## daluo fork 说明：`clone()` 的二进制视图

`clone()` 对 `ArrayBuffer.isView` 的值保留**原构造器、byteOffset、length/byteLength**，
并复制**完整 backing buffer** 后重建独立视图；DataView、TypedArray、Node Buffer、
SharedArrayBuffer 视图分别覆盖。不会再把视图降级成 ArrayBuffer。
判据见 `packages/cosmokit/test/types.test.ts`（GitHub #113）。
