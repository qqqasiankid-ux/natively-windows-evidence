// Backwards-compatible shim: the reviewed inventory now lives in src/lib so
// the packaged main process can enforce it at runtime.
export * from '../src/lib/outboundHosts.mjs';
