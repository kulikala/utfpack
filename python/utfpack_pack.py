#!/usr/bin/env python3
"""utfpack_pack.py - pack files into one JavaScript-safe string (Python side of utfpack).

Packs files (or whole folders) into a compressed string that the utfpack
decoders unpack in the browser: as an ES module, as a plain string, as a
classic script, or as a self-contained HTML fragment.  Only the encoder lives
here; decoding runs in the browser (or in Node with the utfpack package).
The output is character-for-character the same format as the Node side
(`utfpack pack`).

Requirements: Python 3.8 or newer and the standard library only.  The lzma
module is optional; without it only the deflate codec is offered.

Usage:
    python3 utfpack_pack.py pack <paths...> [-o out] [--base dir]
        [--codec auto|deflate|lzma] [--format auto|base91|base64|dense]
        [--served none|gzip|brotli] [--utf8]
        [--emit module|string|script|html] [--string]
        [--name ident] [--global ident] [--sync] [--no-decoder]
        [--cdn jsdelivr|unpkg|url] [--csp]
    python3 utfpack_pack.py pack --scene name=path --scene name=path ...
        [-o out] [--emit script|html] [--global ident] [--sync] [--no-decoder]
        [--cdn jsdelivr|unpkg|url] [--csp]
        [--codec ...] [--format ...] [--served ...] [--utf8]
    python3 utfpack_pack.py decoder --entry <entry> [--emit script|html]
        [--global ident] [-o out]

Library use:
    import utfpack_pack
    result = utfpack_pack.pack({'a.txt': 'text', 'b.bin': b'\\x00\\x01'},
                               emit='html')
    html = utfpack_pack.emit(result, 'html')  # decoder + data
    data_only = utfpack_pack.emit(result, 'html', decoder=False)
    scenes = utfpack_pack.pack_scenes({'one': {...}, 'two': {...}})
    page = utfpack_pack.emit_scenes(scenes, 'html')
    cdn_page = utfpack_pack.emit(result, 'html', cdn='jsdelivr')  # <script src integrity>
    hashes = utfpack_pack.csp_hashes(html)  # "'sha256-...'" per inline script

Differences from the Node side:
  * deflate comes from zlib (level 9) instead of zopfli, so deflate output is
    a little larger.
  * brotli is not in the standard library.  With --served brotli the string
    sizes used to choose among candidates are approximated by gzip sizes; the
    decoder sizes still use the brotli figures.
  * --cdn works for html output only (the classic decoder, with its sha384
    computed here); module output has no .mjs to point at, so it is an error.
  * the "as-is" size on stderr is the unminified size (reported as
    "(not minified)").

License: MIT
"""

import base64
import hashlib
import json
import os
import re
import sys
import urllib.parse

try:
    import zlib
except ImportError:  # pragma: no cover - depends on how Python was built
    zlib = None

try:
    import lzma
except ImportError:  # liblzma was not available when this Python was built
    lzma = None

__all__ = [
    'DECODER_BYTES',
    'GLOBAL_DECODER_BYTES',
    'VERSION',
    'cdn_base',
    'cdn_tag',
    'cdn_url',
    'csp_hashes',
    'decoder_script',
    'decoder_sri',
    'emit',
    'emit_scenes',
    'pack',
    'pack_scenes',
]

# Decoder sizes in bytes (minified, gzip -9, brotli 11) per entry; the same
# values as DECODER_BYTES and GLOBAL_DECODER_BYTES in src/pack.ts.
DECODER_BYTES = {
    'utfpack': {'min': 1097, 'gzip': 676, 'brotli': 616},
    'utfpack/base64': {'min': 793, 'gzip': 501, 'brotli': 439},
    'utfpack/dense': {'min': 2934, 'gzip': 1494, 'brotli': 1368},
    'utfpack/lzma': {'min': 3572, 'gzip': 1855, 'brotli': 1725},
    'utfpack/lzma-base64': {'min': 3268, 'gzip': 1702, 'brotli': 1573},
    'utfpack/lzma-dense': {'min': 5407, 'gzip': 2649, 'brotli': 2444},
}

GLOBAL_DECODER_BYTES = {
    'utfpack': {'min': 1128, 'gzip': 685, 'brotli': 623},
    'utfpack/base64': {'min': 824, 'gzip': 513, 'brotli': 449},
    'utfpack/dense': {'min': 2980, 'gzip': 1508, 'brotli': 1381},
    'utfpack/lzma': {'min': 3650, 'gzip': 1877, 'brotli': 1750},
    'utfpack/lzma-base64': {'min': 3346, 'gzip': 1725, 'brotli': 1597},
    'utfpack/lzma-dense': {'min': 5490, 'gzip': 2669, 'brotli': 2479},
}

# The package version (package.json), used by the jsdelivr and unpkg shorthands.
VERSION = "0.1.0"

# Global-version decoders (the files in dist/global), keyed by entry name.
_DECODERS = {
    "utfpack": "var utfpack=(()=>{\"use strict\";function d(t){let e=new Uint8Array(t.length),a=0,c=0,o=-1,f=0;for(let l of t){let r=l.charCodeAt(0);if(r<32||r>126||'\"<\\\\`'.includes(l))throw Error(\"utfpack: invalid character\");let n=r-32-+(r>34)-+(r>60)-+(r>92)-+(r>96);if(o<0)o=n;else{o+=n*91,a|=o<<c,c+=(o&8191)>88?13:14;do e[f++]=a&255,a>>=8,c-=8;while(c>7);o=-1}}return o>=0&&(e[f++]=(a|o<<c)&255),e.subarray(0,f)}function s(){throw Error(\"utfpack: corrupt data\")}function h(t){let e=0,a=()=>{let n=0,i=1,u;do e>=t.length&&s(),u=t[e++],n+=(u&127)*i,i*=128;while(u>127);return n},c=n=>{n>t.length-e&&s()},o=new TextDecoder(\"utf-8\",{ignoreBOM:!0}),f=[],l=a();c(l);for(let n=l;n>0;n--){let i=a();c(i);let u=o.decode(t.subarray(e,e+=i));f.push([u,a()])}let r={};for(let[n,i]of f){let u=i>>1;c(u);let p=t.subarray(e,e+=u);Object.defineProperty(r,n,{value:i&1?o.decode(p):p.slice(),enumerable:!0,writable:!0,configurable:!0})}return e!==t.length&&s(),r}async function m(t){let e=new Response(t).body.pipeThrough(new DecompressionStream(\"deflate-raw\"));return new Response(e).bytes()}async function A(t){return h(await m(d(t)))}return{unpack:A}})();",
    "utfpack/base64": "var utfpack=(()=>{\"use strict\";function u(){throw Error(\"utfpack: corrupt data\")}function d(e){let t=0,a=()=>{let n=0,r=1,o;do t>=e.length&&u(),o=e[t++],n+=(o&127)*r,r*=128;while(o>127);return n},c=n=>{n>e.length-t&&u()},s=new TextDecoder(\"utf-8\",{ignoreBOM:!0}),i=[],f=a();c(f);for(let n=f;n>0;n--){let r=a();c(r);let o=s.decode(e.subarray(t,t+=r));i.push([o,a()])}let p={};for(let[n,r]of i){let o=r>>1;c(o);let l=e.subarray(t,t+=o);Object.defineProperty(p,n,{value:r&1?s.decode(l):l.slice(),enumerable:!0,writable:!0,configurable:!0})}return t!==e.length&&u(),p}async function m(e){let t=new Response(e).body.pipeThrough(new DecompressionStream(\"deflate-raw\"));return new Response(t).bytes()}function w(e){return Uint8Array.from(atob(e),t=>t.charCodeAt(0))}async function k(e){return d(await m(w(e)))}return{unpack:k}})();",
    "utfpack/dense": "var utfpack=(()=>{\"use strict\";var h=class extends Error{code;constructor(n,e){super(e??`utfpack: ${n}`),this.name=\"UtfpackError\",this.code=n}};var I=new WeakMap,x=new WeakMap,L=new WeakMap;function T(t){return t.toString(2).length}function S(t){return T(t)-1>>3}function j(t){let n=L.get(t);if(n===void 0){let e=t.length>>1;n=new Uint32Array(e+1);for(let r=0;r<e;r++)n[r+1]=n[r]+t[r*2+1];L.set(t,n)}return n}function R(t,n){let e=t.ranges,r=j(e),c=0,u=(e.length>>1)-1;for(;c<=u;){let f=c+u>>1,l=e[f*2],o=e[f*2+1];if(n<l)u=f-1;else if(n>=l+o)c=f+1;else return r[f]+(n-l)}return-1}function P(t){let n=I.get(t);if(n!==void 0)return n;let e=t.classes,r=e.length,c=t.L,u=new Array(c+1);u[0]=1n;for(let o=1;o<=c;o++){let i=0n;for(let s=0;s<r;s++){let a=e[s].width;o>=a&&(i+=BigInt(e[s].count)*u[o-a])}u[o]=i}let f=new Array(c+1);for(let o=0;o<=c;o++){let i=new Array(r+1),s=0n;i[0]=0n;for(let a=0;a<r;a++){let p=e[a].width;o>=p&&(s+=BigInt(e[a].count)*u[o-p]),i[a+1]=s}f[o]=i}let l={L:c,K:S(u[c]),a:u,off:f};return I.set(t,l),x.set(t,{counts:e.map(o=>BigInt(o.count)),widths:e.map(o=>o.width)}),l}function U(t){let n=x.get(t);return n===void 0&&(P(t),n=x.get(t)),n}function W(t,n){if(n===0)return new Uint8Array(0);let e=new Uint8Array(n),r=t.toString(16);r=r.padStart(n*2,\"0\");for(let c=0;c<n;c++)e[c]=parseInt(r.slice(c*2,c*2+2),16);return e}function K(t,n){if(t>=1n<<BigInt(8*n))throw new h(\"bad-value\");return W(t,n)}function v(t,n){if(n.length===0)throw new h(\"bad-length\");let e=P(t),r=t.classes,c=r.length,u=U(t).counts,f=U(t).widths,l=e.L,o=e.K,i=[],s=0n,a=0;for(let d=0;d<n.length;){let B=n.codePointAt(d);d+=B>65535?2:1;let w=-1,A=-1;for(let g=0;g<c;g++){let C=R(r[g],B);if(C>=0){w=g,A=C;break}}if(w<0)throw new h(\"invalid-char\");let m=a+f[w];if(m>l)throw new h(\"bad-length\");s=e.off[m][w]+s*u[w]+BigInt(A),a=m,a===l&&(i.push(K(s,o)),s=0n,a=0)}a>0&&i.push(K(s,S(e.a[a])));let p=0;for(let d of i)p+=d.length;let k=new Uint8Array(p),b=0;for(let d of i)k.set(d,b),b+=d.length;return k}var D={name:\"dense\",classes:[{count:91,width:1,ranges:[32,2,35,25,61,31,93,3,97,30]},{count:1888,width:2,ranges:[160,1888]},{count:61403,width:3,ranges:[2048,6184,8234,47062,57344,7632,65008,271,65280,254]}],L:1024};function y(){throw Error(\"utfpack: corrupt data\")}function E(t){let n=0,e=()=>{let o=0,i=1,s;do n>=t.length&&y(),s=t[n++],o+=(s&127)*i,i*=128;while(s>127);return o},r=o=>{o>t.length-n&&y()},c=new TextDecoder(\"utf-8\",{ignoreBOM:!0}),u=[],f=e();r(f);for(let o=f;o>0;o--){let i=e();r(i);let s=c.decode(t.subarray(n,n+=i));u.push([s,e()])}let l={};for(let[o,i]of u){let s=i>>1;r(s);let a=t.subarray(n,n+=s);Object.defineProperty(l,o,{value:i&1?c.decode(a):a.slice(),enumerable:!0,writable:!0,configurable:!0})}return n!==t.length&&y(),l}async function O(t){let n=new Response(t).body.pipeThrough(new DecompressionStream(\"deflate-raw\"));return new Response(n).bytes()}async function M(t){return E(await O(t))}async function V(t){return M(v(D,t))}return{UtfpackError:h,unpack:V}})();",
    "utfpack/lzma": "var utfpack=(()=>{\"use strict\";function U(e){let t=new Uint8Array(e.length),i=0,r=0,n=-1,h=0;for(let m of e){let f=m.charCodeAt(0);if(f<32||f>126||'\"<\\\\`'.includes(m))throw Error(\"utfpack: invalid character\");let a=f-32-+(f>34)-+(f>60)-+(f>92)-+(f>96);if(n<0)n=a;else{n+=a*91,i|=n<<r,r+=(n&8191)>88?13:14;do t[h++]=i&255,i>>=8,r-=8;while(r>7);n=-1}}return n>=0&&(t[h++]=(i|n<<r)&255),t.subarray(0,h)}function O(){throw Error(\"utfpack: corrupt data\")}function B(e){let t=0,i=()=>{let a=0,o=1,w;do t>=e.length&&O(),w=e[t++],a+=(w&127)*o,o*=128;while(w>127);return a},r=a=>{a>e.length-t&&O()},n=new TextDecoder(\"utf-8\",{ignoreBOM:!0}),h=[],m=i();r(m);for(let a=m;a>0;a--){let o=i();r(o);let w=n.decode(e.subarray(t,t+=o));h.push([w,i()])}let f={};for(let[a,o]of h){let w=o>>1;r(w);let C=e.subarray(t,t+=w);Object.defineProperty(f,a,{value:o&1?n.decode(C):C.slice(),enumerable:!0,writable:!0,configurable:!0})}return t!==e.length&&O(),f}var rt=\"utfpack: corrupt LZMA data\";function k(){throw new Error(rt)}function c(e){return new Uint16Array(e).fill(1024)}var E=class{src;pos;range;code;constructor(t){(t.length<5||t[0]!==0)&&k(),this.src=t,this.pos=5,this.range=4294967295,this.code=(t[1]<<24|t[2]<<16|t[3]<<8|t[4])>>>0}byte(){return this.pos>=this.src.length&&k(),this.src[this.pos++]}normalize(){this.range<16777216&&(this.range=this.range<<8>>>0,this.code=(this.code<<8|this.byte())>>>0)}bit(t,i){let r=t[i],n=(this.range>>>11)*r;return this.code<n?(this.range=n,t[i]=r+(2048-r>>5),this.normalize(),0):(this.range=this.range-n>>>0,this.code=this.code-n>>>0,t[i]=r-(r>>5),this.normalize(),1)}direct(t){let i=0;for(;t-- >0;)this.range>>>=1,this.code>=this.range?(this.code=this.code-this.range>>>0,i=i<<1|1):i<<=1,this.normalize();return i}};function L(e,t,i,r){let n=1;for(let h=0;h<r;h++)n=n<<1|e.bit(t,i+n);return n-(1<<r)}function q(e,t,i,r){let n=1,h=0;for(let m=0;m<r;m++){let f=e.bit(t,i+n);n=n<<1|f,h|=f<<m}return h}function D(e){e.length<13&&k();let t=e[0];t>=225&&k();let i=t%9,r=Math.floor(t/9)%5,n=Math.floor(t/45),h=(e[5]|e[6]<<8|e[7]<<16|e[8]<<24)>>>0,m=(e[9]|e[10]<<8|e[11]<<16|e[12]<<24)>>>0,f=!(h===4294967295&&m===4294967295),a=m*4294967296+h,o=new E(e.subarray(13)),w=c(192),C=c(12),F=c(12),I=c(12),J=c(12),K=c(192),N=c(256),Q=c(114),V=c(16),W=c(2),X=c(128),Y=c(128),_=c(256),$=c(2),tt=c(128),et=c(128),nt=c(256),P=c(768<<i+r),ot=(1<<n)-1,it=(1<<r)-1,G=(x,g,M,p,v)=>o.bit(x,0)===0?L(o,g,v<<3,3):o.bit(x,1)===0?8+L(o,M,v<<3,3):16+L(o,p,0,8),b,R=!1;if(f)try{b=new Uint8Array(a)}catch{k()}else b=new Uint8Array(65536),R=!0;let u=0,H=x=>{if(u+x<=b.length)return;R||k();let g=b.length;for(;g<u+x;)g*=2;let M=new Uint8Array(g);M.set(b),b=M},s=0,d=0,A=0,z=0,S=0;for(;!(f&&u===a);){let x=u&ot;if(o.bit(w,(s<<4)+x)===0){let p=u===0?0:b[u-1],y=(((u&it)<<i)+(p>>>8-i))*768,l=1;if(s<7)do l=l<<1|o.bit(P,y+l);while(l<256);else{d>=u&&k();let T=b[u-d-1];do{let j=T>>>7&1;T=T<<1&255;let Z=o.bit(P,y+(1+j<<8)+l);if(l=l<<1|Z,j!==Z){for(;l<256;)l=l<<1|o.bit(P,y+l);break}}while(l<256)}H(1),b[u++]=l,s=s<4?0:s<10?s-3:s-6;continue}let g;if(o.bit(C,s)!==0){if(g=0,o.bit(F,s)===0)o.bit(K,(s<<4)+x)===0&&(s=s<7?9:11,g=1);else{let p;o.bit(I,s)===0?p=A:(o.bit(J,s)===0?p=z:(p=S,S=z),z=A),A=d,d=p}g===0&&(g=G($,tt,et,nt,x)+2,s=s<7?8:11)}else{S=z,z=A,A=d;let p=G(W,X,Y,_,x);g=p+2,s=s<7?7:10;let v=p<4?p:3,y=L(o,N,v<<6,6);if(y<4)d=y;else{let l=(y>>>1)-1;d=(2|y&1)*2**l,y<14?d+=q(o,Q,d-y-1,l):(d+=o.direct(l-4)*16,d+=q(o,V,0,4))}if(d===4294967295){f&&u!==a&&k();break}}d>=u&&k(),H(g);let M=u-d-1;for(let p=0;p<g;p++)b[u++]=b[M++]}return R?b.slice(0,u):b}function ut(e){return B(D(U(e)))}async function pt(e){return B(D(U(e)))}return{unpack:pt,unpackSync:ut}})();",
    "utfpack/lzma-base64": "var utfpack=(()=>{\"use strict\";function L(){throw Error(\"utfpack: corrupt data\")}function O(e){let t=0,o=()=>{let h=0,n=1,m;do t>=e.length&&L(),m=e[t++],h+=(m&127)*n,n*=128;while(m>127);return h},c=h=>{h>e.length-t&&L()},r=new TextDecoder(\"utf-8\",{ignoreBOM:!0}),b=[],y=o();c(y);for(let h=y;h>0;h--){let n=o();c(n);let m=r.decode(e.subarray(t,t+=n));b.push([m,o()])}let x={};for(let[h,n]of b){let m=n>>1;c(m);let C=e.subarray(t,t+=m);Object.defineProperty(x,h,{value:n&1?r.decode(C):C.slice(),enumerable:!0,writable:!0,configurable:!0})}return t!==e.length&&L(),x}function P(e){return Uint8Array.from(atob(e),t=>t.charCodeAt(0))}var it=\"utfpack: corrupt LZMA data\";function k(){throw new Error(it)}function s(e){return new Uint16Array(e).fill(1024)}var v=class{src;pos;range;code;constructor(t){(t.length<5||t[0]!==0)&&k(),this.src=t,this.pos=5,this.range=4294967295,this.code=(t[1]<<24|t[2]<<16|t[3]<<8|t[4])>>>0}byte(){return this.pos>=this.src.length&&k(),this.src[this.pos++]}normalize(){this.range<16777216&&(this.range=this.range<<8>>>0,this.code=(this.code<<8|this.byte())>>>0)}bit(t,o){let c=t[o],r=(this.range>>>11)*c;return this.code<r?(this.range=r,t[o]=c+(2048-c>>5),this.normalize(),0):(this.range=this.range-r>>>0,this.code=this.code-r>>>0,t[o]=c-(c>>5),this.normalize(),1)}direct(t){let o=0;for(;t-- >0;)this.range>>>=1,this.code>=this.range?(this.code=this.code-this.range>>>0,o=o<<1|1):o<<=1,this.normalize();return o}};function S(e,t,o,c){let r=1;for(let b=0;b<c;b++)r=r<<1|e.bit(t,o+r);return r-(1<<c)}function q(e,t,o,c){let r=1,b=0;for(let y=0;y<c;y++){let x=e.bit(t,o+r);r=r<<1|x,b|=x<<y}return b}function G(e){e.length<13&&k();let t=e[0];t>=225&&k();let o=t%9,c=Math.floor(t/9)%5,r=Math.floor(t/45),b=(e[5]|e[6]<<8|e[7]<<16|e[8]<<24)>>>0,y=(e[9]|e[10]<<8|e[11]<<16|e[12]<<24)>>>0,x=!(b===4294967295&&y===4294967295),h=y*4294967296+b,n=new v(e.subarray(13)),m=s(192),C=s(12),F=s(12),I=s(12),J=s(12),K=s(192),N=s(256),Q=s(114),V=s(16),W=s(2),X=s(128),Y=s(128),_=s(256),$=s(2),tt=s(128),et=s(128),nt=s(256),T=s(768<<o+c),ot=(1<<r)-1,rt=(1<<c)-1,E=(g,d,M,a,A)=>n.bit(g,0)===0?S(n,d,A<<3,3):n.bit(g,1)===0?8+S(n,M,A<<3,3):16+S(n,a,0,8),p,U=!1;if(x)try{p=new Uint8Array(h)}catch{k()}else p=new Uint8Array(65536),U=!0;let l=0,H=g=>{if(l+g<=p.length)return;U||k();let d=p.length;for(;d<l+g;)d*=2;let M=new Uint8Array(d);M.set(p),p=M},i=0,u=0,R=0,z=0,B=0;for(;!(x&&l===h);){let g=l&ot;if(n.bit(m,(i<<4)+g)===0){let a=l===0?0:p[l-1],w=(((l&rt)<<o)+(a>>>8-o))*768,f=1;if(i<7)do f=f<<1|n.bit(T,w+f);while(f<256);else{u>=l&&k();let D=p[l-u-1];do{let j=D>>>7&1;D=D<<1&255;let Z=n.bit(T,w+(1+j<<8)+f);if(f=f<<1|Z,j!==Z){for(;f<256;)f=f<<1|n.bit(T,w+f);break}}while(f<256)}H(1),p[l++]=f,i=i<4?0:i<10?i-3:i-6;continue}let d;if(n.bit(C,i)!==0){if(d=0,n.bit(F,i)===0)n.bit(K,(i<<4)+g)===0&&(i=i<7?9:11,d=1);else{let a;n.bit(I,i)===0?a=R:(n.bit(J,i)===0?a=z:(a=B,B=z),z=R),R=u,u=a}d===0&&(d=E($,tt,et,nt,g)+2,i=i<7?8:11)}else{B=z,z=R,R=u;let a=E(W,X,Y,_,g);d=a+2,i=i<7?7:10;let A=a<4?a:3,w=S(n,N,A<<6,6);if(w<4)u=w;else{let f=(w>>>1)-1;u=(2|w&1)*2**f,w<14?u+=q(n,Q,u-w-1,f):(u+=n.direct(f-4)*16,u+=q(n,V,0,4))}if(u===4294967295){x&&l!==h&&k();break}}u>=l&&k(),H(d);let M=l-u-1;for(let a=0;a<d;a++)p[l++]=p[M++]}return U?p.slice(0,l):p}function ht(e){return O(G(P(e)))}async function pt(e){return O(G(P(e)))}return{unpack:pt,unpackSync:ht}})();",
    "utfpack/lzma-dense": "var utfpack=(()=>{\"use strict\";function X(){throw Error(\"utfpack: corrupt data\")}function F(e){let t=0,n=()=>{let i=0,o=1,l;do t>=e.length&&X(),l=e[t++],i+=(l&127)*o,o*=128;while(l>127);return i},r=i=>{i>e.length-t&&X()},s=new TextDecoder(\"utf-8\",{ignoreBOM:!0}),c=[],f=n();r(f);for(let i=f;i>0;i--){let o=n();r(o);let l=s.decode(e.subarray(t,t+=o));c.push([l,n()])}let u={};for(let[i,o]of c){let l=o>>1;r(l);let a=e.subarray(t,t+=l);Object.defineProperty(u,i,{value:o&1?s.decode(a):a.slice(),enumerable:!0,writable:!0,configurable:!0})}return t!==e.length&&X(),u}var M=class extends Error{code;constructor(t,n){super(n??`utfpack: ${t}`),this.name=\"UtfpackError\",this.code=t}};var tt=new WeakMap,N=new WeakMap,et=new WeakMap;function pt(e){return e.toString(2).length}function st(e){return pt(e)-1>>3}function gt(e){let t=et.get(e);if(t===void 0){let n=e.length>>1;t=new Uint32Array(n+1);for(let r=0;r<n;r++)t[r+1]=t[r]+e[r*2+1];et.set(e,t)}return t}function wt(e,t){let n=e.ranges,r=gt(n),s=0,c=(n.length>>1)-1;for(;s<=c;){let f=s+c>>1,u=n[f*2],i=n[f*2+1];if(t<u)c=f-1;else if(t>=u+i)s=f+1;else return r[f]+(t-u)}return-1}function rt(e){let t=tt.get(e);if(t!==void 0)return t;let n=e.classes,r=n.length,s=e.L,c=new Array(s+1);c[0]=1n;for(let i=1;i<=s;i++){let o=0n;for(let l=0;l<r;l++){let a=n[l].width;i>=a&&(o+=BigInt(n[l].count)*c[i-a])}c[i]=o}let f=new Array(s+1);for(let i=0;i<=s;i++){let o=new Array(r+1),l=0n;o[0]=0n;for(let a=0;a<r;a++){let A=n[a].width;i>=A&&(l+=BigInt(n[a].count)*c[i-A]),o[a+1]=l}f[i]=o}let u={L:s,K:st(c[s]),a:c,off:f};return tt.set(e,u),N.set(e,{counts:n.map(i=>BigInt(i.count)),widths:n.map(i=>i.width)}),u}function nt(e){let t=N.get(e);return t===void 0&&(rt(e),t=N.get(e)),t}function xt(e,t){if(t===0)return new Uint8Array(0);let n=new Uint8Array(t),r=e.toString(16);r=r.padStart(t*2,\"0\");for(let s=0;s<t;s++)n[s]=parseInt(r.slice(s*2,s*2+2),16);return n}function ot(e,t){if(e>=1n<<BigInt(8*t))throw new M(\"bad-value\");return xt(e,t)}function Z(e,t){if(t.length===0)throw new M(\"bad-length\");let n=rt(e),r=e.classes,s=r.length,c=nt(e).counts,f=nt(e).widths,u=n.L,i=n.K,o=[],l=0n,a=0;for(let y=0;y<t.length;){let R=t.codePointAt(y);y+=R>65535?2:1;let C=-1,O=-1;for(let S=0;S<s;S++){let E=wt(r[S],R);if(E>=0){C=S,O=E;break}}if(C<0)throw new M(\"invalid-char\");let U=a+f[C];if(U>u)throw new M(\"bad-length\");l=n.off[U][C]+l*c[C]+BigInt(O),a=U,a===u&&(o.push(ot(l,i)),l=0n,a=0)}a>0&&o.push(ot(l,st(n.a[a])));let A=0;for(let y of o)A+=y.length;let K=new Uint8Array(A),T=0;for(let y of o)K.set(y,T),T+=y.length;return K}var $={name:\"dense\",classes:[{count:91,width:1,ranges:[32,2,35,25,61,31,93,3,97,30]},{count:1888,width:2,ranges:[160,1888]},{count:61403,width:3,ranges:[2048,6184,8234,47062,57344,7632,65008,271,65280,254]}],L:1024};var mt=\"utfpack: corrupt LZMA data\";function L(){throw new Error(mt)}function d(e){return new Uint16Array(e).fill(1024)}var q=class{src;pos;range;code;constructor(t){(t.length<5||t[0]!==0)&&L(),this.src=t,this.pos=5,this.range=4294967295,this.code=(t[1]<<24|t[2]<<16|t[3]<<8|t[4])>>>0}byte(){return this.pos>=this.src.length&&L(),this.src[this.pos++]}normalize(){this.range<16777216&&(this.range=this.range<<8>>>0,this.code=(this.code<<8|this.byte())>>>0)}bit(t,n){let r=t[n],s=(this.range>>>11)*r;return this.code<s?(this.range=s,t[n]=r+(2048-r>>5),this.normalize(),0):(this.range=this.range-s>>>0,this.code=this.code-s>>>0,t[n]=r-(r>>5),this.normalize(),1)}direct(t){let n=0;for(;t-- >0;)this.range>>>=1,this.code>=this.range?(this.code=this.code-this.range>>>0,n=n<<1|1):n<<=1,this.normalize();return n}};function j(e,t,n,r){let s=1;for(let c=0;c<r;c++)s=s<<1|e.bit(t,n+s);return s-(1<<r)}function it(e,t,n,r){let s=1,c=0;for(let f=0;f<r;f++){let u=e.bit(t,n+s);s=s<<1|u,c|=u<<f}return c}function J(e){e.length<13&&L();let t=e[0];t>=225&&L();let n=t%9,r=Math.floor(t/9)%5,s=Math.floor(t/45),c=(e[5]|e[6]<<8|e[7]<<16|e[8]<<24)>>>0,f=(e[9]|e[10]<<8|e[11]<<16|e[12]<<24)>>>0,u=!(c===4294967295&&f===4294967295),i=f*4294967296+c,o=new q(e.subarray(13)),l=d(192),a=d(12),A=d(12),K=d(12),T=d(12),y=d(192),R=d(256),C=d(114),O=d(16),U=d(2),S=d(128),E=d(128),ct=d(256),lt=d(2),ft=d(128),at=d(128),ut=d(256),D=d(768<<n+r),ht=(1<<s)-1,dt=(1<<r)-1,Q=(k,b,I,w,z)=>o.bit(k,0)===0?j(o,b,z<<3,3):o.bit(k,1)===0?8+j(o,I,z<<3,3):16+j(o,w,0,8),m,G=!1;if(u)try{m=new Uint8Array(i)}catch{L()}else m=new Uint8Array(65536),G=!0;let g=0,V=k=>{if(g+k<=m.length)return;G||L();let b=m.length;for(;b<g+k;)b*=2;let I=new Uint8Array(b);I.set(m),m=I},h=0,x=0,P=0,v=0,W=0;for(;!(u&&g===i);){let k=g&ht;if(o.bit(l,(h<<4)+k)===0){let w=g===0?0:m[g-1],B=(((g&dt)<<n)+(w>>>8-n))*768,p=1;if(h<7)do p=p<<1|o.bit(D,B+p);while(p<256);else{x>=g&&L();let H=m[g-x-1];do{let Y=H>>>7&1;H=H<<1&255;let _=o.bit(D,B+(1+Y<<8)+p);if(p=p<<1|_,Y!==_){for(;p<256;)p=p<<1|o.bit(D,B+p);break}}while(p<256)}V(1),m[g++]=p,h=h<4?0:h<10?h-3:h-6;continue}let b;if(o.bit(a,h)!==0){if(b=0,o.bit(A,h)===0)o.bit(y,(h<<4)+k)===0&&(h=h<7?9:11,b=1);else{let w;o.bit(K,h)===0?w=P:(o.bit(T,h)===0?w=v:(w=W,W=v),v=P),P=x,x=w}b===0&&(b=Q(lt,ft,at,ut,k)+2,h=h<7?8:11)}else{W=v,v=P,P=x;let w=Q(U,S,E,ct,k);b=w+2,h=h<7?7:10;let z=w<4?w:3,B=j(o,R,z<<6,6);if(B<4)x=B;else{let p=(B>>>1)-1;x=(2|B&1)*2**p,B<14?x+=it(o,C,x-B-1,p):(x+=o.direct(p-4)*16,x+=it(o,O,0,4))}if(x===4294967295){u&&g!==i&&L();break}}x>=g&&L(),V(b);let I=g-x-1;for(let w=0;w<b;w++)m[g++]=m[I++]}return G?m.slice(0,g):m}function Ut(e){return F(J(Z($,e)))}async function Pt(e){return F(J(Z($,e)))}return{unpack:Pt,unpackSync:Ut}})();",
}

_GLOBAL_PREFIX = 'var utfpack='
_ENTRIES = tuple(DECODER_BYTES)
_CODECS = ('deflate', 'lzma')
_FORMATS = ('base91', 'base64', 'dense')
_SERVED = ('none', 'gzip', 'brotli')
_EMIT_MODES = ('module', 'string', 'script', 'html')


def _error(message):
    return ValueError('utfpack: ' + message)


# ---------------------------------------------------------------- identifiers

# Names that are valid JS identifiers but not usable as --name, a scene name or
# --global (the same list as RESERVED_NAMES in src/pack.ts).
_RESERVED_NAMES = (
    # ECMAScript reserved words
    'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
    'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false',
    'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new',
    'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try',
    'typeof', 'var', 'void', 'while', 'with', 'yield',
    # strict-mode reserved words and contextual keywords
    'let', 'static', 'implements', 'interface', 'package', 'private',
    'protected', 'public', 'await',
    # window properties
    'globalThis', 'window', 'self', 'top', 'parent', 'frames', 'opener',
    'document', 'location', 'name', 'history', 'navigator', 'screen',
    'origin', 'closed', 'length', 'status', 'frameElement', 'customElements',
    'localStorage', 'sessionStorage', 'indexedDB', 'crypto', 'performance',
    'caches',
    # global values and special names
    'undefined', 'NaN', 'Infinity', 'eval', 'arguments', '__proto__',
    'constructor', 'prototype', 'hasOwnProperty', 'toString', 'valueOf',
)
_RESERVED = frozenset(_RESERVED_NAMES)


def _is_identifier(value):
    # Same rule as the Node side: /^[A-Za-z_$][A-Za-z0-9_$]*$/ (ASCII only).
    if not value:
        return False
    first = value[0]
    if not (('a' <= first <= 'z') or ('A' <= first <= 'Z') or first in '_$'):
        return False
    for ch in value[1:]:
        if not (('a' <= ch <= 'z') or ('A' <= ch <= 'Z') or ('0' <= ch <= '9')
                or ch in '_$'):
            return False
    return True


def _check_identifier(value, label):
    if not isinstance(value, str) or not _is_identifier(value):
        raise _error('%s is not a JS identifier: %s' % (label, value))
    if value in _RESERVED:
        raise _error('%s is a reserved name: %s' % (label, value))


def _check_not_global(value, global_name, label):
    if value == global_name:
        raise _error('%s is the same as the decoder global name: %s'
                     % (label, value))


# ----------------------------------------------------------------- base91

_ALPHABET = ''.join(
    chr(cp) for cp in range(0x20, 0x7F) if cp not in (0x22, 0x3C, 0x5C, 0x60)
)


def encode_base91(data):
    b = 0
    n = 0
    out = []
    for byte in data:
        b |= byte << n
        n += 8
        if n > 13:
            v = b & 8191
            if v > 88:
                b >>= 13
                n -= 13
            else:
                v = b & 16383
                b >>= 14
                n -= 14
            out.append(_ALPHABET[v % 91])
            out.append(_ALPHABET[v // 91])
    if n:
        out.append(_ALPHABET[b % 91])
        if n > 7 or b > 90:
            out.append(_ALPHABET[b // 91])
    return ''.join(out)


def encode_base64(data):
    import base64
    return base64.b64encode(bytes(data)).decode('ascii')


# ------------------------------------------------------------------ dense
#
# Enumerative coding over three character classes (1, 2 and 3 UTF-8 bytes
# wide) in blocks of L = 1024 bytes of output; the same profile as `dense` in
# src/profiles.ts.

_DENSE_COUNTS = (91, 1888, 61403)
_DENSE_WIDTHS = (1, 2, 3)
_DENSE_RANGES = (
    (0x20, 2, 0x23, 25, 0x3D, 31, 0x5D, 3, 0x61, 30),
    (0xA0, 1888),
    (
        0x800, 0x1828,
        0x202A, 0xB7D6,
        0xE000, 0x1DD0,
        0xFDF0, 0x10F,
        0xFF00, 0xFE,
    ),
)
_DENSE_L = 1024


def _log256_floor(value):
    if value <= 0:
        raise _error('log256 of a non-positive value')
    return (value.bit_length() - 1) // 8


class _Dense(object):
    def __init__(self):
        counts = _DENSE_COUNTS
        widths = _DENSE_WIDTHS
        n = len(counts)
        L = _DENSE_L

        self.chars = []
        for ranges, count in zip(_DENSE_RANGES, counts):
            table = []
            for i in range(0, len(ranges), 2):
                start = ranges[i]
                table.extend(chr(start + k) for k in range(ranges[i + 1]))
            if len(table) != count:
                raise _error('dense range total %d != count %d'
                             % (len(table), count))
            self.chars.append(table)

        a = [0] * (L + 1)
        a[0] = 1
        for m in range(1, L + 1):
            total = 0
            for i in range(n):
                if m >= widths[i]:
                    total += counts[i] * a[m - widths[i]]
            a[m] = total
        self.a = a
        self.K = _log256_floor(a[L])

        off = []
        for m in range(L + 1):
            row = [0] * (n + 1)
            running = 0
            for i in range(n):
                if m >= widths[i]:
                    running += counts[i] * a[m - widths[i]]
                row[i + 1] = running
            off.append(row)
        self.off = off

    def tail_length(self, r):
        target = 256 ** r
        lo, hi = 1, _DENSE_L
        if self.a[hi] < target:
            raise _error('no tail length for r=%d' % r)
        while lo < hi:
            mid = (lo + hi) // 2
            if self.a[mid] >= target:
                hi = mid
            else:
                lo = mid + 1
        return lo, _log256_floor(self.a[lo])

    def encode_block(self, X, m):
        counts = _DENSE_COUNTS
        widths = _DENSE_WIDTHS
        chars = self.chars
        off = self.off
        out = []
        while m > 0:
            row = off[m]
            i = 0
            while i < 2 and X >= row[i + 1]:
                i += 1
            X, idx = divmod(X - row[i], counts[i])
            m -= widths[i]
            out.append(chars[i][idx])
        if m != 0 or X != 0:
            raise _error('leftover value while encoding')
        out.reverse()
        return ''.join(out)

    def encode(self, data):
        K = self.K
        blocks = []
        pos = 0
        n = len(data)
        while n - pos >= K:
            X = int.from_bytes(data[pos:pos + K], 'big')
            blocks.append(self.encode_block(X, _DENSE_L))
            pos += K
        r = n - pos
        if r > 0:
            Lp, k = self.tail_length(r)
            X = int.from_bytes(bytes(data[pos:]) + b'\x00' * (k - r), 'big')
            blocks.append(self.encode_block(X, Lp))
        return ''.join(blocks)


_dense_engine = None


def encode_dense(data):
    global _dense_engine
    if _dense_engine is None:
        _dense_engine = _Dense()
    return _dense_engine.encode(bytes(data))


def _encode_format(data, fmt):
    if fmt == 'base91':
        return encode_base91(data)
    if fmt == 'base64':
        return encode_base64(data)
    return encode_dense(data)


# -------------------------------------------------------------- container

def _varint(value):
    out = bytearray()
    while value >= 0x80:
        out.append((value & 0x7F) | 0x80)
        value >>= 7
    out.append(value)
    return bytes(out)


def _is_text(data):
    try:
        data.decode('utf-8')
        return True
    except UnicodeDecodeError:
        return False


def _prepare_entries(files):
    entries = []
    for name, data in files.items():
        if not isinstance(name, str):
            raise _error('file name must be a string: %r' % (name,))
        if isinstance(data, str):
            try:
                data = data.encode('utf-8')
            except UnicodeEncodeError:
                raise _error('malformed file data (lone surrogate): %s' % name)
        elif isinstance(data, (bytes, bytearray, memoryview)):
            data = bytes(data)
        else:
            raise _error('file data must be a str or bytes')
        entries.append((name, data))
    return entries


def pack_container(entries):
    """Container (D-1): varint(count), then per entry varint(name bytes), the
    name (UTF-8), varint(length * 2 + text flag), then all data."""
    seen = set()
    head = [_varint(len(entries))]
    body = []
    for name, data in entries:
        if name in seen:
            raise _error('duplicate entry name: %s' % name)
        seen.add(name)
        try:
            raw_name = name.encode('utf-8')
        except UnicodeEncodeError:
            raise _error('malformed file name: %s' % name)
        head.append(_varint(len(raw_name)))
        head.append(raw_name)
        head.append(_varint(len(data) * 2 + (1 if _is_text(data) else 0)))
        body.append(data)
    return b''.join(head) + b''.join(body)


# ------------------------------------------------------------ compression

def _need_zlib():
    if zlib is None:
        raise _error('the zlib module is required (this Python was built '
                     'without zlib)')


def _compress_deflate(data):
    _need_zlib()
    c = zlib.compressobj(9, zlib.DEFLATED, -15, 9)
    return c.compress(data) + c.flush()


def _compress_lzma(data):
    if lzma is None:
        raise _error('this Python has no lzma module (it was built without '
                     'liblzma); use --codec deflate')
    raw = lzma.compress(
        data,
        format=lzma.FORMAT_RAW,
        filters=[{'id': lzma.FILTER_LZMA1, 'preset': 9 | lzma.PRESET_EXTREME}],
    )
    lc, lp, pb = 3, 0, 2
    header = bytes([(pb * 5 + lp) * 9 + lc]) \
        + (64 * 1024 * 1024).to_bytes(4, 'little') \
        + len(data).to_bytes(8, 'little')
    return header + raw


def _compress(data, codec):
    if codec == 'deflate':
        return _compress_deflate(data)
    return _compress_lzma(data)


def _entry_of(codec, fmt):
    if codec == 'deflate':
        return 'utfpack' if fmt == 'base91' else 'utfpack/' + fmt
    return 'utfpack/lzma' if fmt == 'base91' else 'utfpack/lzma-' + fmt


def _gzip_size(raw):
    _need_zlib()
    c = zlib.compressobj(9, zlib.DEFLATED, 31)
    return len(c.compress(raw) + c.flush())


def _string_cost(s, served):
    raw = s.encode('utf-8')
    if served == 'none':
        return len(raw)
    # brotli is not in the standard library: gzip stands in for it.
    return _gzip_size(raw)


def _estimate(s, entry, served, table=None, decoder_on_page=True):
    cost = _string_cost(s, served)
    if not decoder_on_page:
        return cost
    decoder = (DECODER_BYTES if table is None else table)[entry]
    return cost + decoder['min' if served == 'none' else served]


def _decoder_bytes_of(entry, served, on_page=True):
    if not on_page:
        return 0
    decoder = GLOBAL_DECODER_BYTES.get(entry)
    if decoder is None:
        raise _error('no decoder size for %s' % entry)
    return decoder['min' if served == 'none' else served]


def _validate_options(codec, fmt, served, emit_mode='module'):
    if codec not in ('auto',) + _CODECS:
        raise _error('unknown codec: %s' % (codec,))
    if fmt not in ('auto',) + _FORMATS:
        raise _error('unknown format: %s' % (fmt,))
    if served not in _SERVED:
        raise _error('unknown served: %s' % (served,))
    if emit_mode not in _EMIT_MODES:
        raise _error('unknown emit mode: %s' % (emit_mode,))


def _candidates(codec, fmt, utf8):
    if codec == 'auto':
        codecs = ['deflate'] + (['lzma'] if lzma is not None else [])
    else:
        codecs = [codec]
    formats = list(_FORMATS) if fmt == 'auto' else [fmt]
    allow_dense = True if fmt != 'auto' else bool(utf8)
    return codecs, formats, allow_dense


def pack(files, codec='auto', format='auto', served='none', utf8=False,
         emit='module', cdn=False):
    """Pack `files` (name -> str or bytes) into one string.

    `emit` says how the result will be rendered: 'script' and 'html' choose
    among the candidates with GLOBAL_DECODER_BYTES (the decoder that goes into
    the page), 'module' and 'string' with DECODER_BYTES.  cdn=True says the
    decoder is loaded from a CDN, so the page does not carry it: the decoder
    counts as 0 bytes and only the data string sizes are compared.

    Returns {'string', 'codec', 'format', 'entry', 'module'}.
    """
    _validate_options(codec, format, served, emit)
    table = GLOBAL_DECODER_BYTES if emit in ('script', 'html') else None
    container = pack_container(_prepare_entries(files))
    codecs, formats, allow_dense = _candidates(codec, format, utf8)

    best = None
    for c in codecs:
        data = _compress(container, c)
        for f in formats:
            if f == 'dense' and not allow_dense:
                continue
            entry = _entry_of(c, f)
            string = _encode_format(data, f)
            size = _estimate(string, entry, served, table, not cdn)
            if best is None or size < best['size']:
                best = {'codec': c, 'format': f, 'entry': entry,
                        'string': string, 'size': size}
    if best is None:
        raise _error('no candidate format')

    module = 'import{unpack}from"%s";export default unpack(%s);\n' % (
        best['entry'], _json_string(best['string']))
    return {
        'string': best['string'],
        'codec': best['codec'],
        'format': best['format'],
        'entry': best['entry'],
        'module': module,
    }


def pack_scenes(scenes, codec='auto', format='auto', served='none',
                utf8=False, emit='script', cdn=False):
    """Pack several scenes (name -> files) with one shared codec and format.

    Returns {'codec', 'format', 'entry', 'strings'} where strings maps each
    scene name to its string.  Scenes are always rendered as script or html, so
    the candidates are chosen with GLOBAL_DECODER_BYTES (`emit` is accepted for
    symmetry with pack()).  cdn=True counts the decoder as 0 bytes (it is
    loaded from a CDN).
    """
    _validate_options(codec, format, served, emit)
    names = list(scenes)
    if not names:
        raise _error('no scenes')
    for n in names:
        if not scenes[n]:
            raise _error('empty scene: %s' % (n,))
    containers = [pack_container(_prepare_entries(scenes[n])) for n in names]
    codecs, formats, allow_dense = _candidates(codec, format, utf8)

    best = None
    for c in codecs:
        # compress once per scene and codec (not once per format)
        data = [_compress(container, c) for container in containers]
        for f in formats:
            if f == 'dense' and not allow_dense:
                continue
            entry = _entry_of(c, f)
            strings = [_encode_format(d, f) for d in data]
            size = _decoder_bytes_of(entry, served, not cdn)
            for s in strings:
                size += _string_cost(s, served)
            if best is None or size < best['size']:
                best = {'codec': c, 'format': f, 'entry': entry,
                        'strings': strings, 'size': size}
    if best is None:
        raise _error('no candidate format')
    return {
        'codec': best['codec'],
        'format': best['format'],
        'entry': best['entry'],
        'strings': dict(zip(names, best['strings'])),
    }


# ------------------------------------------------------------------- emit

def _json_string(s):
    # Same as JS JSON.stringify for a well-formed string: escapes ", \,
    # control characters; leaves U+2028, U+2029 and non-ASCII as they are.
    return json.dumps(s, ensure_ascii=False)


def decoder_script(entry, global_name='utfpack'):
    """The global-version decoder for `entry` (no trailing newline)."""
    text = _DECODERS.get(entry)
    if text is None:
        raise _error('unknown entry: %s' % (entry,))
    if global_name is not None:
        _check_identifier(global_name, 'global')
    if not text.startswith(_GLOBAL_PREFIX):
        raise _error('decoder for %s does not start with %s'
                     % (entry, _GLOBAL_PREFIX))
    if global_name is None or global_name == 'utfpack':
        return text
    return 'var %s=%s' % (global_name, text[len(_GLOBAL_PREFIX):])


# ---------------------------------------------------------------- CDN

# A base URL the caller writes: http(s), no trailing slash, and only characters
# that go as they are into an HTML attribute, a JS string and an import map
# (same rule as cdnBase in src/pack.ts).
_CDN_URL = re.compile(
    r'^https?://[A-Za-z0-9._~%!$()*+,;=:@\[\]-][A-Za-z0-9._~%!$()*+,;=:@\[\]/-]*\Z')


def cdn_base(base, version=None):
    """Resolve a CDN base: 'jsdelivr' and 'unpkg' become the version-pinned
    package root; anything else must be an http(s) URL without a trailing slash."""
    version = VERSION if version is None else version
    if base == 'jsdelivr':
        return 'https://cdn.jsdelivr.net/npm/utfpack@%s' % version
    if base == 'unpkg':
        return 'https://unpkg.com/utfpack@%s' % version
    message = ('cdn base must be jsdelivr, unpkg or an http(s) URL '
               'without a trailing slash: %s' % (base,))
    if not isinstance(base, str) or not _CDN_URL.match(base) \
            or base.endswith('/'):
        raise _error(message)
    # Rebuild the value as a URL: a host, no credentials, no query or fragment
    # (rejects https://user:pass@host, https://: and https://@host).
    try:
        parts = urllib.parse.urlsplit(base)
        parts.port  # raises ValueError for a bad port
    except ValueError:
        raise _error(message) from None
    authority = base.split('/')[2]
    if parts.scheme not in ('http', 'https') or not parts.hostname \
            or '@' in authority or parts.query or parts.fragment \
            or '?' in base or '#' in base:
        raise _error(message)
    # The integrity values belong to this version: a version in the URL must be it.
    pinned = re.search(r'(?:^|/)utfpack@([^/]*)', parts.path)
    if pinned and pinned.group(1) != version:
        raise _error('pin the exact version %s in the CDN URL (the integrity '
                     'values belong to utfpack@%s): %s' % (version, version, base))
    return base


def _cdn_file(entry):
    if entry not in _DECODERS:
        raise _error('unknown entry: %s' % (entry,))
    return 'utfpack' if entry == 'utfpack' else entry[len('utfpack/'):]


def cdn_url(base, entry):
    """`<base>/dist/cdn/<name>.js` for an entry (the classic decoder)."""
    return '%s/dist/cdn/%s.js' % (cdn_base(base), _cdn_file(entry))


def decoder_sri(entry):
    """`sha384-<base64>` of the embedded decoder (UTF-8); equals the value in
    dist/cdn/sri.json for `<name>.js`."""
    _cdn_file(entry)
    digest = hashlib.sha384(decoder_script(entry).encode('utf-8')).digest()
    return 'sha384-' + base64.b64encode(digest).decode('ascii')


def cdn_tag(entry, base):
    """`<script src integrity crossorigin>` that loads the classic decoder."""
    return ('<script src="%s" integrity="%s" crossorigin="anonymous">'
            '</script>\n' % (cdn_url(base, entry), decoder_sri(entry)))


_INLINE_SCRIPT = re.compile(r'<script>(.*?)</script>', re.S)


def csp_hashes(html):
    """The CSP source expressions ("'sha256-...'") of the inline scripts in an
    html output, in order; scripts with attributes (the CDN tag) are skipped."""
    return ["'sha256-%s'" % base64.b64encode(
        hashlib.sha256(body.encode('utf-8')).digest()).decode('ascii')
        for body in _INLINE_SCRIPT.findall(html)]


def _check_cdn_mode(mode, global_name, decoder):
    if mode == 'module':
        raise _error('module output with --cdn is not supported in Python '
                     '(no .mjs is embedded); use the Node side')
    if mode != 'html':
        raise _error('cdn needs emit html, not %s' % mode
                     + (' (a classic script cannot load another script '
                        'synchronously)' if mode == 'script' else ''))
    if not decoder:
        raise _error('cdn cannot be combined with decoder=False')
    if global_name not in (None, 'utfpack'):
        raise _error('cdn cannot be combined with a global name '
                     '(the CDN file defines utfpack)')


def _emit_text(string, mode, name, global_name, sync):
    fn = 'unpackSync' if sync else 'unpack'
    script = 'globalThis.%s=%s.%s(%s);\n' % (
        name, global_name, fn, _json_string(string))
    if mode == 'script':
        return script
    return '<script>' + script[:-1] + '</script>\n'


def _check_emit_options(codec, global_name, sync):
    global_name = 'utfpack' if global_name is None else global_name
    _check_identifier(global_name, 'global')
    sync = bool(sync)
    if sync and codec != 'lzma':
        raise _error('sync needs the lzma codec')
    return global_name, sync


def _decoder_prefix(entry, mode, global_name):
    text = decoder_script(entry, global_name)
    return text + '\n' if mode == 'script' \
        else '<script>' + text + '</script>\n'


def emit(result, mode, name='utfpackData', global_name='utfpack', sync=False,
         decoder=True, cdn=None):
    """Render a pack() result as 'module', 'string', 'script' or 'html'.

    'script' and 'html' return the global decoder followed by the data script;
    decoder=False leaves the decoder out.  cdn='jsdelivr'|'unpkg'|<url> (html
    only) puts a <script src integrity crossorigin> in place of the decoder.
    """
    if mode not in _EMIT_MODES:
        raise _error('unknown emit mode: %s' % (mode,))
    if cdn is not None:
        _check_cdn_mode(mode, global_name, decoder)
    if mode == 'module':
        return result['module']
    if mode == 'string':
        return result['string']
    name = 'utfpackData' if name is None else name
    _check_identifier(name, 'name')
    global_name, sync = _check_emit_options(
        result['codec'], global_name, sync)
    _check_not_global(name, global_name, 'name')
    if cdn is not None:
        prefix = cdn_tag(result['entry'], cdn)
    else:
        prefix = _decoder_prefix(result['entry'], mode, global_name) \
            if decoder else ''
    return prefix + _emit_text(result['string'], mode, name, global_name, sync)


def emit_scenes(result, mode, global_name='utfpack', sync=False, decoder=True,
                cdn=None):
    """Render a pack_scenes() result: the decoder followed by one script per
    scene (mode 'script' or 'html'; cdn is html only)."""
    if mode not in ('script', 'html'):
        raise _error('unknown emit mode: %s' % (mode,))
    if cdn is not None:
        _check_cdn_mode(mode, global_name, decoder)
    global_name, sync = _check_emit_options(
        result['codec'], global_name, sync)
    names = list(result['strings'])
    for name in names:
        _check_identifier(name, 'scene name')
        _check_not_global(name, global_name, 'scene name')
    out = []
    if cdn is not None:
        out.append(cdn_tag(result['entry'], cdn))
    elif decoder:
        out.append(_decoder_prefix(result['entry'], mode, global_name))
    for name in names:
        out.append(_emit_text(result['strings'][name], mode, name,
                              global_name, sync))
    return ''.join(out)


# -------------------------------------------------------------------- CLI

class _CliError(Exception):
    pass


def _fail(message):
    raise _CliError(message)


def _utf16_key(s):
    # JS compares strings by UTF-16 code unit; this key sorts the same way.
    return s.encode('utf-16-be', 'surrogatepass')


def _skip_symlink(path):
    sys.stderr.write('utfpack: skipping symlink: %s\n' % path)


def _walk(directory, out, exclude):
    with os.scandir(directory) as it:
        entries = sorted(it, key=lambda e: _utf16_key(e.name))
    for entry in entries:
        path = os.path.join(directory, entry.name)
        if entry.is_symlink():
            _skip_symlink(path)
        elif entry.is_dir(follow_symlinks=False):
            _walk(path, out, exclude)
        elif entry.is_file(follow_symlinks=False):
            if exclude is None or os.path.abspath(path) != exclude:
                out.append(path)


def _collect(paths, base_option, exclude=None):
    if not paths:
        _fail('no input paths')
    explicit_base = None if base_option is None else os.path.abspath(base_option)
    found = []
    for given in paths:
        absolute = os.path.abspath(given)
        if not os.path.exists(absolute):
            _fail('no such file or directory: %s' % given)
        if os.path.islink(absolute):
            _skip_symlink(given)
            continue
        base = explicit_base if explicit_base is not None \
            else os.path.dirname(absolute)
        files = []
        if os.path.isdir(absolute):
            _walk(absolute, files, exclude)
        elif os.path.isfile(absolute):
            if exclude is None or absolute != exclude:
                files.append(absolute)
        else:
            _fail('not a regular file or directory: %s' % given)
        for file in files:
            name = os.path.relpath(file, base).replace(os.sep, '/')
            if name in ('', '.', '..') or name.startswith('../'):
                _fail('%s is outside the base directory' % file)
            with open(file, 'rb') as handle:
                found.append((name, handle.read()))
    found.sort(key=lambda item: _utf16_key(item[0]))
    for i in range(1, len(found)):
        if found[i][0] == found[i - 1][0]:
            _fail('duplicate name: %s' % found[i][0])
    return found


def _as_is_size(files):
    texts = {}
    for name, data in files:
        try:
            text = data.decode('utf-8')
        except UnicodeDecodeError:
            return None
        if text.startswith('\ufeff'):
            text = text[1:]
        texts[name] = text
    source = 'export default %s;' % json.dumps(
        texts, ensure_ascii=False, separators=(',', ':'))
    return len(source.encode('utf-8'))


def _write_output(output, content):
    raw = content.encode('utf-8')
    if output is None:
        sys.stdout.flush()
        sys.stdout.buffer.write(raw)
        sys.stdout.buffer.flush()
    else:
        with open(output, 'wb') as handle:
            handle.write(raw)


def _pack_codec(args, script_output):
    # --sync needs the lzma entries: for script / html output a missing --codec
    # becomes lzma, and deflate with --sync is refused before packing.  With
    # module / string output --sync is not used.
    sync = script_output and args.sync
    codec = args.codec if args.codec is not None \
        else ('lzma' if sync else 'auto')
    if sync and codec == 'deflate':
        _fail('--sync needs the lzma codec')
    return codec


def _check_cdn_args(args, mode):
    # same rules as the Node CLI; module output is refused in Python
    if args.cdn is not None:
        if mode == 'module':
            _fail('module output with --cdn is not supported in Python '
                  '(no .mjs is embedded); use --emit html or the Node side')
        if mode != 'html':
            _fail('--cdn needs --emit html, not %s' % mode
                  + (' (a classic script cannot load another script '
                     'synchronously)' if mode == 'script' else ''))
        if args.no_decoder:
            _fail('--cdn cannot be combined with --no-decoder')
        if args.global_name is not None:
            _fail('--cdn cannot be combined with --global '
                  '(the CDN file defines utfpack)')
        cdn_base(args.cdn)
    if args.csp and mode != 'html':
        _fail('--csp needs --emit html, not %s' % mode)


def _write_csp(args, content):
    if args.csp:
        for value in csp_hashes(content):
            sys.stderr.write(value + '\n')


def _command_pack_scenes(args, output):
    if args.paths:
        _fail('--scene cannot be combined with input paths')
    if args.base is not None:
        _fail('--scene cannot be combined with --base')
    if args.name is not None:
        _fail('--scene cannot be combined with --name')
    if args.string:
        _fail('--scene cannot be combined with --string')
    emit_mode = args.emit if args.emit is not None else 'html'
    if emit_mode not in ('script', 'html'):
        _fail('--scene needs --emit script or html, not %s' % emit_mode)
    codec = _pack_codec(args, True)
    if args.global_name is not None:
        _check_identifier(args.global_name, '--global')
    _check_cdn_args(args, emit_mode)

    exclude = None if output is None else os.path.abspath(output)
    record = {}
    for spec in args.scene:
        eq = spec.find('=')
        if eq <= 0:
            _fail('--scene needs <name>=<path>: %s' % spec)
        name, path = spec[:eq], spec[eq + 1:]
        _check_identifier(name, 'scene name')
        _check_not_global(name, args.global_name or 'utfpack', 'scene name')
        if name in record:
            _fail('duplicate scene name: %s' % name)
        if path == '':
            _fail('--scene needs <name>=<path>: %s' % spec)
        is_directory = os.path.isdir(path)
        files = _collect([path], path if is_directory else None, exclude)
        record[name] = dict(files)

    result = pack_scenes(record, codec=codec, format=args.format,
                         served=args.served, utf8=args.utf8, emit=emit_mode,
                         cdn=args.cdn is not None)
    with_decoder = not args.no_decoder
    content = emit_scenes(result, emit_mode, global_name=args.global_name,
                          sync=args.sync, decoder=with_decoder, cdn=args.cdn)
    _write_output(output, content)

    decoder_bytes = GLOBAL_DECODER_BYTES[result['entry']]['min'] \
        if with_decoder and args.cdn is None else 0
    scene_bytes = ' '.join(
        '%s=%d' % (name, len(string.encode('utf-8')))
        for name, string in result['strings'].items())
    sys.stderr.write(
        'codec=%s format=%s entry=%s decoder=%d scenes: %s output=%d\n' % (
            result['codec'], result['format'], result['entry'],
            decoder_bytes, scene_bytes, len(content.encode('utf-8'))))
    _write_csp(args, content)


def _command_pack(args):
    output = args.output
    if args.scene:
        _command_pack_scenes(args, output)
        return
    if args.string and args.emit is not None and args.emit != 'string':
        _fail('--string conflicts with --emit ' + args.emit)
    mode = 'string' if args.string else (args.emit or 'module')
    script_output = mode in ('script', 'html')
    if args.no_decoder and not script_output:
        _fail('--no-decoder needs --emit script or html')
    codec = _pack_codec(args, script_output)
    _check_cdn_args(args, mode)
    # --name and --global are used (and checked) for script and html only
    name = args.name if args.name is not None else 'utfpackData'
    global_name = args.global_name if args.global_name is not None \
        else 'utfpack'
    if script_output:
        _check_identifier(name, '--name')
        _check_identifier(global_name, '--global')
        _check_not_global(name, global_name, '--name')

    files = _collect(args.paths, args.base,
                     None if output is None else os.path.abspath(output))
    result = pack(dict(files), codec=codec, format=args.format,
                  served=args.served, utf8=args.utf8, emit=mode,
                  cdn=args.cdn is not None)
    content = emit(result, mode, name=name, global_name=global_name,
                   sync=args.sync, decoder=not args.no_decoder, cdn=args.cdn)
    _write_output(output, content)

    size = _as_is_size(files)
    as_is = 'n/a' if size is None else '%d (not minified)' % size
    sys.stderr.write('codec=%s format=%s entry=%s output=%d as-is=%s\n' % (
        result['codec'], result['format'], result['entry'],
        len(content.encode('utf-8')), as_is))
    _write_csp(args, content)


def _command_decoder(args):
    if args.paths:
        _fail('decoder takes no input paths')
    if args.entry is None:
        _fail('decoder needs --entry <entry>')
    if args.entry not in _ENTRIES:
        _fail('unknown entry: %s' % args.entry)
    mode = args.emit if args.emit is not None else 'script'
    if mode not in ('script', 'html'):
        _fail('decoder needs --emit script or html, not %s' % mode)
    if args.global_name is not None:
        _check_identifier(args.global_name, '--global')
    text = decoder_script(args.entry, args.global_name)
    content = text + '\n' if mode == 'script' \
        else '<script>' + text + '</script>\n'
    _write_output(args.output, content)


def _build_parser():
    import argparse

    class Parser(argparse.ArgumentParser):
        def error(self, message):
            # usage errors look like every other error: one line, exit code 1
            sys.stderr.write('utfpack: %s\n' % message)
            raise SystemExit(1)

    parser = Parser(
        prog='utfpack_pack.py',
        description=('Pack files into one JavaScript-safe string for the '
                     'utfpack decoders (encoder only; decoding runs in the '
                     'browser).'),
        epilog=('Notes: deflate uses zlib level 9. The brotli figures are not '
                'computed here (brotli is not in the Python standard '
                'library): with --served brotli the string sizes used to '
                'choose a candidate are approximated by gzip sizes. The '
                '"as-is" size on stderr is not minified.'),
        allow_abbrev=False,
    )
    parser.add_argument('command', choices=('pack', 'decoder'),
                        help='pack: pack files or scenes; decoder: print a '
                             'bundled global-version decoder')
    parser.add_argument('paths', nargs='*', help='files or folders to pack')
    parser.add_argument('-o', '--output', metavar='OUT',
                        help='output file (default: stdout)')
    parser.add_argument('--base', metavar='DIR',
                        help='names are relative to DIR (default: the parent '
                             'of each path)')
    parser.add_argument('--codec', choices=('auto', 'deflate', 'lzma'),
                        help='default auto; with --sync default lzma')
    parser.add_argument('--format',
                        choices=('auto', 'base91', 'base64', 'dense'),
                        default='auto')
    parser.add_argument('--served', choices=_SERVED, default='none',
                        help='how the output is served; brotli is '
                             'approximated by gzip')
    parser.add_argument('--utf8', action='store_true',
                        help='allow dense with --format auto (UTF-8 output)')
    parser.add_argument('--emit', choices=_EMIT_MODES,
                        help='module (default), string, script or html; with '
                             '--scene or decoder: script or html')
    parser.add_argument('--string', action='store_true',
                        help='same as --emit string')
    parser.add_argument('--name', metavar='IDENT',
                        help='global variable that receives the data '
                             '(script and html output; default utfpackData)')
    parser.add_argument('--global', dest='global_name', metavar='IDENT',
                        help='global name of the decoder (default utfpack)')
    parser.add_argument('--sync', action='store_true',
                        help='use unpackSync (script and html output; lzma only)')
    parser.add_argument('--scene', action='append', metavar='NAME=PATH',
                        help='one scene; give it twice or more')
    parser.add_argument('--no-decoder', action='store_true',
                        help='script and html output: leave the decoder out')
    parser.add_argument('--cdn', metavar='BASE',
                        help='html output: load the decoder from a CDN '
                             '(jsdelivr, unpkg or an http(s) URL without a '
                             'trailing slash) with a sha384 integrity')
    parser.add_argument('--csp', action='store_true',
                        help='html output: print the sha256 of each inline '
                             'script to stderr (for CSP script-src)')
    parser.add_argument('--entry', choices=_ENTRIES, metavar='ENTRY',
                        help='decoder: one of ' + ', '.join(_ENTRIES))
    return parser


def main(argv=None):
    parser = _build_parser()
    args = parser.parse_intermixed_args(argv)
    try:
        if args.command == 'pack':
            _command_pack(args)
        else:
            _command_decoder(args)
    except (_CliError, ValueError, OSError) as error:
        message = str(error)
        if message.startswith('utfpack: '):
            message = message[len('utfpack: '):]
        sys.stderr.write('utfpack: %s\n' % message)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
