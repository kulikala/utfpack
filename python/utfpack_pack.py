#!/usr/bin/env python3
"""utfpack_pack.py - pack files into one JavaScript-safe string (Python side of utfpack).

Packs files (or whole folders) into a compressed string that the utfpack
decoders unpack in the browser.  The output is data only: an ES module that
exports the string, the plain string, a classic script, or an HTML fragment.
The page loads a utfpack decoder itself (from any host) and combines it with
the data; with --embed-decoder the decoder of the chosen format goes into the
output.  Only the encoder lives here; decoding runs in the browser (or in Node
with the utfpack package).  The output is character-for-character the same
format as the Node side (`utfpack pack`).

The first character of a string is a marker for the codec and the format:
deflate A base91, B base64, C dense; lzma D base91, E base64, F dense.

Requirements: Python 3.8 or newer and the standard library only.  The lzma
module is optional; without it only the deflate codec is offered.

Usage:
    python3 utfpack_pack.py pack <paths...> [-o out] [--base dir]
        [--codec auto|deflate|lzma] [--format auto|base91|base64|dense]
        [--ascii] [--emit module|string|script|html] [--string]
        [--name ident] [--global ident] [--sync] [--embed-decoder] [--csp]
    python3 utfpack_pack.py pack --scene name=path --scene name=path ...
        [-o out] [--emit script|html] [--global ident] [--sync]
        [--embed-decoder] [--csp] [--codec ...] [--format ...] [--ascii]
    python3 utfpack_pack.py decoder --entry <entry> [--emit script|html]
        [--global ident] [-o out]

Library use:
    import utfpack_pack
    result = utfpack_pack.pack({'a.txt': 'text', 'b.bin': b'\\x00\\x01'})
    module = utfpack_pack.emit(result, 'module')  # export default "<string>";
    html = utfpack_pack.emit(result, 'html')      # <script>globalThis.utfpackData=...
    scenes = utfpack_pack.pack_scenes({'one': {...}, 'two': {...}})
    page = utfpack_pack.emit_scenes(scenes, 'html')
    inline = utfpack_pack.pack(files, emit='html', embed_decoder=True)
    inline_page = utfpack_pack.emit(inline, 'html', embed_decoder=True)
    hashes = utfpack_pack.csp_hashes(inline_page)  # "'sha256-...'" per inline script

Differences from the Node side:
  * deflate comes from zlib (level 9) instead of zopfli, so deflate output is
    a little larger.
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
    'csp_hashes',
    'decoder_script',
    'decoder_sri',
    'emit',
    'emit_scenes',
    'pack',
    'pack_scenes',
]

# Minified decoder sizes in bytes per entry; the same values as DECODER_BYTES
# (ES modules) and GLOBAL_DECODER_BYTES (classic scripts) in src/pack.ts.
# 'utfpack' decodes all six formats, the other entries one each.
DECODER_BYTES = {
    'utfpack': 7794,
    'utfpack/base91': 1447,
    'utfpack/base64': 1143,
    'utfpack/dense': 4587,
    'utfpack/lzma': 3894,
    'utfpack/lzma-base64': 3590,
    'utfpack/lzma-dense': 7071,
}

GLOBAL_DECODER_BYTES = {
    'utfpack': 8008,
    'utfpack/base91': 1493,
    'utfpack/base64': 1189,
    'utfpack/dense': 4635,
    'utfpack/lzma': 3954,
    'utfpack/lzma-base64': 3650,
    'utfpack/lzma-dense': 7131,
}

# The package version (package.json).
VERSION = "0.2.0"

# Global-version decoders (the files in dist/global), keyed by entry name.
_DECODERS = {
    "utfpack": "var utfpack=(()=>{\"use strict\";function $(e){let t=new Uint8Array(e.length),n=0,o=0,r=-1,i=0;for(let f of e){let c=f.charCodeAt(0);if(c<32||c>126||'\"<\\\\`'.includes(f))throw Error(\"utfpack: invalid character\");let l=c-32-+(c>34)-+(c>60)-+(c>92)-+(c>96);if(r<0)r=l;else{r+=l*91,n|=r<<o,o+=(r&8191)>88?13:14;do t[i++]=n&255,n>>=8,o-=8;while(o>7);r=-1}}return r>=0&&(t[i++]=(n|r<<o)&255),t.subarray(0,i)}function O(){throw Error(\"utfpack: corrupt data\")}function F(e){let t=0,n=()=>{let s=0,u=1,a;do t>=e.length&&O(),a=e[t++],s+=(a&127)*u,u*=128;while(a>127);return s},o=s=>{s>e.length-t&&O()},r=new TextDecoder(\"utf-8\",{ignoreBOM:!0,fatal:!0}),i=s=>{try{return r.decode(s)}catch{return O()}},f=[],c=n();o(c);for(let s=c;s>0;s--){let u=n();o(u);let a=i(e.subarray(t,t+=u));f.push([a,n()])}let l={};for(let[s,u]of f){let a=Math.floor(u/2);o(a),Object.hasOwn(l,s)&&O();let y=e.subarray(t,t+=a);Object.defineProperty(l,s,{value:u%2?i(y):y.slice(),enumerable:!0,writable:!0,configurable:!0})}return t!==e.length&&O(),l}var x=class extends Error{code;constructor(t,n){super(n??`utfpack: ${t}`),this.name=\"UtfpackError\",this.code=t}};var tt=new WeakMap,j=new WeakMap,et=new WeakMap;function xt(e){return e.toString(2).length}function rt(e){return xt(e)-1>>3}function yt(e){let t=et.get(e);if(t===void 0){let n=e.length>>1;t=new Uint32Array(n+1);for(let o=0;o<n;o++)t[o+1]=t[o]+e[o*2+1];et.set(e,t)}return t}function kt(e,t){let n=e.ranges,o=yt(n),r=0,i=(n.length>>1)-1;for(;r<=i;){let f=r+i>>1,c=n[f*2],l=n[f*2+1];if(t<c)i=f-1;else if(t>=c+l)r=f+1;else return o[f]+(t-c)}return-1}function st(e){let t=tt.get(e);if(t!==void 0)return t;let n=e.classes,o=n.length,r=e.L,i=new Array(r+1);i[0]=1n;for(let l=1;l<=r;l++){let s=0n;for(let u=0;u<o;u++){let a=n[u].width;l>=a&&(s+=BigInt(n[u].count)*i[l-a])}i[l]=s}let f=new Array(r+1);for(let l=0;l<=r;l++){let s=new Array(o+1),u=0n;s[0]=0n;for(let a=0;a<o;a++){let y=n[a].width;l>=y&&(u+=BigInt(n[a].count)*i[l-y]),s[a+1]=u}f[l]=s}let c={L:r,K:rt(i[r]),a:i,off:f};return tt.set(e,c),j.set(e,{counts:n.map(l=>BigInt(l.count)),widths:n.map(l=>l.width)}),c}function nt(e){let t=j.get(e);return t===void 0&&(st(e),t=j.get(e)),t}function Bt(e,t){if(t===0)return new Uint8Array(0);let n=new Uint8Array(t),o=e.toString(16);o=o.padStart(t*2,\"0\");for(let r=0;r<t;r++)n[r]=parseInt(o.slice(r*2,r*2+2),16);return n}function ot(e,t){if(e>=1n<<BigInt(8*t))throw new x(\"bad-value\");return Bt(e,t)}function it(e,t){if(t.length===0)throw new x(\"bad-length\");let n=st(e),o=e.classes,r=o.length,i=nt(e).counts,f=nt(e).widths,c=n.L,l=n.K,s=[],u=0n,a=0;for(let k=0;k<t.length;){let v=t.codePointAt(k);k+=v>65535?2:1;let U=-1,T=-1;for(let I=0;I<r;I++){let G=kt(o[I],v);if(G>=0){U=I,T=G;break}}if(U<0)throw new x(\"invalid-char\");let L=a+f[U];if(L>c)throw new x(\"bad-length\");u=n.off[L][U]+u*i[U]+BigInt(T),a=L,a===c&&(s.push(ot(u,l)),u=0n,a=0)}a>0&&s.push(ot(u,rt(n.a[a])));let y=0;for(let k of s)y+=k.length;let R=new Uint8Array(y),W=0;for(let k of s)R.set(k,W),W+=k.length;return R}var ct=\"ABCDEF\";async function ft(e){let t=new Response(e).body.pipeThrough(new DecompressionStream(\"deflate-raw\"));return new Uint8Array(await new Response(t).arrayBuffer())}function lt(e){return Uint8Array.from(atob(e),t=>t.charCodeAt(0))}var Ct=\"utfpack: corrupt LZMA data\";function M(){throw new Error(Ct)}function p(e){return new Uint16Array(e).fill(1024)}var Y=class{src;pos;range;code;constructor(t){(t.length<5||t[0]!==0)&&M(),this.src=t,this.pos=5,this.range=4294967295,this.code=(t[1]<<24|t[2]<<16|t[3]<<8|t[4])>>>0}byte(){return this.pos>=this.src.length&&M(),this.src[this.pos++]}normalize(){this.range<16777216&&(this.range=this.range<<8>>>0,this.code=(this.code<<8|this.byte())>>>0)}bit(t,n){let o=t[n],r=(this.range>>>11)*o;return this.code<r?(this.range=r,t[n]=o+(2048-o>>5),this.normalize(),0):(this.range=this.range-r>>>0,this.code=this.code-r>>>0,t[n]=o-(o>>5),this.normalize(),1)}direct(t){let n=0;for(;t-- >0;)this.range>>>=1,this.code>=this.range?(this.code=this.code-this.range>>>0,n=n<<1|1):n<<=1,this.normalize();return n}};function z(e,t,n,o){let r=1;for(let i=0;i<o;i++)r=r<<1|e.bit(t,n+r);return r-(1<<o)}function at(e,t,n,o){let r=1,i=0;for(let f=0;f<o;f++){let c=e.bit(t,n+r);r=r<<1|c,i|=c<<f}return i}function Q(e){e.length<13&&M();let t=e[0];t>=225&&M();let n=t%9,o=Math.floor(t/9)%5,r=Math.floor(t/45),i=(e[5]|e[6]<<8|e[7]<<16|e[8]<<24)>>>0,f=(e[9]|e[10]<<8|e[11]<<16|e[12]<<24)>>>0,c=!(i===4294967295&&f===4294967295),l=f*4294967296+i,s=new Y(e.subarray(13)),u=p(192),a=p(12),y=p(12),R=p(12),W=p(12),k=p(192),v=p(256),U=p(114),T=p(16),L=p(2),I=p(128),G=p(128),pt=p(256),dt=p(2),mt=p(128),wt=p(128),gt=p(256),K=p(768<<n+o),bt=(1<<r)-1,At=(1<<o)-1,q=(B,A,E,w,P)=>s.bit(B,0)===0?z(s,A,P<<3,3):s.bit(B,1)===0?8+z(s,E,P<<3,3):16+z(s,w,0,8),b,N=!1;if(c)try{b=new Uint8Array(l)}catch{M()}else b=new Uint8Array(65536),N=!0;let m=0,J=B=>{if(m+B<=b.length)return;N||M();let A=b.length;for(;A<m+B;)A*=2;let E=new Uint8Array(A);E.set(b),b=E},h=0,g=0,S=0,D=0,X=0;for(;!(c&&m===l);){let B=m&bt;if(s.bit(u,(h<<4)+B)===0){let w=m===0?0:b[m-1],C=(((m&At)<<n)+(w>>>8-n))*768,d=1;if(h<7)do d=d<<1|s.bit(K,C+d);while(d<256);else{g>=m&&M();let H=b[m-g-1];do{let Z=H>>>7&1;H=H<<1&255;let _=s.bit(K,C+(1+Z<<8)+d);if(d=d<<1|_,Z!==_){for(;d<256;)d=d<<1|s.bit(K,C+d);break}}while(d<256)}J(1),b[m++]=d,h=h<4?0:h<10?h-3:h-6;continue}let A;if(s.bit(a,h)!==0){if(A=0,s.bit(y,h)===0)s.bit(k,(h<<4)+B)===0&&(h=h<7?9:11,A=1);else{let w;s.bit(R,h)===0?w=S:(s.bit(W,h)===0?w=D:(w=X,X=D),D=S),S=g,g=w}A===0&&(A=q(dt,mt,wt,gt,B)+2,h=h<7?8:11)}else{X=D,D=S,S=g;let w=q(L,I,G,pt,B);A=w+2,h=h<7?7:10;let P=w<4?w:3,C=z(s,v,P<<6,6);if(C<4)g=C;else{let d=(C>>>1)-1;g=(2|C&1)*2**d,C<14?g+=at(s,U,g-C-1,d):(g+=s.direct(d-4)*16,g+=at(s,T,0,4))}if(g===4294967295){c&&m!==l&&M();break}}g>=m&&M(),J(A);let E=m-g-1;for(let w=0;w<A;w++)b[m++]=b[E++]}return N?b.slice(0,m):b}var Mt=[\"W121P1V131U\",\"X57111211124231316191625261916251H2K29161827262I2OW12D2JP162G2a1226Ey39V625Rm34133311HH177P517P3123162113143A1V1M2113143N2B7t12D42226262C22s11c12k11323k111121219R46HAB1155a1LG144d2111G128162214W1211UTv2B1Eh19732\",\"WW2M4191317F1P511B5W1Gg1w1b117121531I1F22T48222M17113431G1H24O76422M17112122Y119A2311E9131M17121531I1F24C71B8222M17121531X134IB11633121132111232333CM1LLA8131N1G31Q312224A7A39131N1A1531U3124A12H9131f121G2431A4Q5I3O191127VA41Cm111C88Db1211151O111A11A125119A42W1C1B2R1111142314141414141C13O125n18161Db1c114KN443132734DC11A4e111512i11Y3No1Rc4142711142f1142X1142711142F1v1142Z25T3Q6s2262WK1S3v27IDJ329IED13Fq1W193A6A6B5A6v2752Y1115c2AVX113g125Bi14Q6B3v17t1h1A6A6Et2111111111131X1H81T9C3UDu1Me1NF3-15h12BB1L41612315i131B1I1SD1Y1X84w26m81151C3183212411183D17X281PY2131B12252311111114131716456m19124A2I1U3q114121N1115212G1212111M111A52222622222Y14m1464x12_7MBW5Xf11d33b31t42c82n3325j111512u181FN9717171717171717X1-2Y1Q141p2z7G1f16611351B111111111111111111111112111116212121212M12612C111111111111111111111112111116212121212M12437h1W32Ec29He28l11WCjaS3t19yAKl141AU4m2268m31i3O32813141N544A6u1Ao1QCOD1c18POU7l1ED1B471P1f1N3184A2V3o11132252111OG55C6262697171i149124p3814AszAN4n1aW2We6k821112A1111223eCX1hBIW22s18j13b22i11\"],Ut=\"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_\";function It(e){let t=[],n=0,o=()=>{let i=0,f=0;for(;;){let c=Ut.indexOf(e[n++]);if(c<32)return i+c*2**f;i+=(c-32)*2**f,f+=5}},r=0;for(;n<e.length;){let i=r+o(),f=o();t.push(i,f),r=i+f}return t}function V(e){let t=It(Mt[e]),n=0;for(let o=1;o<t.length;o+=2)n+=t[o];return{count:n,width:e+1,ranges:t}}var ut={name:\"dense\",classes:[V(0),V(1),V(2)],L:1024};function ht(e){let t=typeof e==\"string\"&&e!==\"\"?ct.indexOf(e[0]):-1;if(t<0)throw new x(\"bad-format\",\"utfpack: not a utfpack string (unknown marker)\");let n=e.slice(1),o=t%3;return[t>2,o===0?$(n):o===1?lt(n):it(ut,n)]}function Ht(e){let[t,n]=ht(e);if(!t)throw new x(\"bad-format\",\"utfpack: unpackSync needs an lzma string; use unpack for a deflate string\");return F(Q(n))}async function Ft(e){let[t,n]=ht(e);return F(t?Q(n):await ft(n))}return{UtfpackError:x,unpack:Ft,unpackSync:Ht}})();",
    "utfpack/base91": "var utfpack=(()=>{\"use strict\";function m(t){let e=new Uint8Array(t.length),o=0,a=0,n=-1,i=0;for(let l of t){let c=l.charCodeAt(0);if(c<32||c>126||'\"<\\\\`'.includes(l))throw Error(\"utfpack: invalid character\");let s=c-32-+(c>34)-+(c>60)-+(c>92)-+(c>96);if(n<0)n=s;else{n+=s*91,o|=n<<a,a+=(n&8191)>88?13:14;do e[i++]=o&255,o>>=8,a-=8;while(a>7);n=-1}}return n>=0&&(e[i++]=(o|n<<a)&255),e.subarray(0,i)}function p(){throw Error(\"utfpack: corrupt data\")}function w(t){let e=0,o=()=>{let r=0,f=1,u;do e>=t.length&&p(),u=t[e++],r+=(u&127)*f,f*=128;while(u>127);return r},a=r=>{r>t.length-e&&p()},n=new TextDecoder(\"utf-8\",{ignoreBOM:!0,fatal:!0}),i=r=>{try{return n.decode(r)}catch{return p()}},l=[],c=o();a(c);for(let r=c;r>0;r--){let f=o();a(f);let u=i(t.subarray(e,e+=f));l.push([u,o()])}let s={};for(let[r,f]of l){let u=Math.floor(f/2);a(u),Object.hasOwn(s,r)&&p();let h=t.subarray(e,e+=u);Object.defineProperty(s,r,{value:f%2?i(h):h.slice(),enumerable:!0,writable:!0,configurable:!0})}return e!==t.length&&p(),s}var d=class extends Error{code;constructor(e,o){super(o??`utfpack: ${e}`),this.name=\"UtfpackError\",this.code=e}};function x(t,e){if(typeof t!=\"string\"||t[0]!==e)throw new d(\"bad-format\");return t.slice(1)}async function k(t){let e=new Response(t).body.pipeThrough(new DecompressionStream(\"deflate-raw\"));return new Uint8Array(await new Response(e).arrayBuffer())}async function y(t){return w(await k(t))}async function R(t){return y(m(x(t,\"A\")))}return{UtfpackError:d,unpack:R}})();",
    "utfpack/base64": "var utfpack=(()=>{\"use strict\";function c(){throw Error(\"utfpack: corrupt data\")}function m(t){let e=0,a=()=>{let r=0,n=1,o;do e>=t.length&&c(),o=t[e++],r+=(o&127)*n,n*=128;while(o>127);return r},f=r=>{r>t.length-e&&c()},x=new TextDecoder(\"utf-8\",{ignoreBOM:!0,fatal:!0}),i=r=>{try{return x.decode(r)}catch{return c()}},p=[],l=a();f(l);for(let r=l;r>0;r--){let n=a();f(n);let o=i(t.subarray(e,e+=n));p.push([o,a()])}let s={};for(let[r,n]of p){let o=Math.floor(n/2);f(o),Object.hasOwn(s,r)&&c();let d=t.subarray(e,e+=o);Object.defineProperty(s,r,{value:n%2?i(d):d.slice(),enumerable:!0,writable:!0,configurable:!0})}return e!==t.length&&c(),s}var u=class extends Error{code;constructor(e,a){super(a??`utfpack: ${e}`),this.name=\"UtfpackError\",this.code=e}};function h(t,e){if(typeof t!=\"string\"||t[0]!==e)throw new u(\"bad-format\");return t.slice(1)}async function k(t){let e=new Response(t).body.pipeThrough(new DecompressionStream(\"deflate-raw\"));return new Uint8Array(await new Response(e).arrayBuffer())}async function w(t){return m(await k(t))}function y(t){return Uint8Array.from(atob(t),e=>e.charCodeAt(0))}async function R(t){return w(y(h(t,\"B\")))}return{UtfpackError:u,unpack:R}})();",
    "utfpack/dense": "var utfpack=(()=>{\"use strict\";var h=class extends Error{code;constructor(n,e){super(e??`utfpack: ${n}`),this.name=\"UtfpackError\",this.code=n}};var D=new WeakMap,B=new WeakMap,M=new WeakMap;function X(t){return t.toString(2).length}function U(t){return X(t)-1>>3}function G(t){let n=M.get(t);if(n===void 0){let e=t.length>>1;n=new Uint32Array(e+1);for(let o=0;o<e;o++)n[o+1]=n[o]+t[o*2+1];M.set(t,n)}return n}function T(t,n){let e=t.ranges,o=G(e),c=0,f=(e.length>>1)-1;for(;c<=f;){let l=c+f>>1,u=e[l*2],i=e[l*2+1];if(n<u)f=l-1;else if(n>=u+i)c=l+1;else return o[l]+(n-u)}return-1}function L(t){let n=D.get(t);if(n!==void 0)return n;let e=t.classes,o=e.length,c=t.L,f=new Array(c+1);f[0]=1n;for(let i=1;i<=c;i++){let r=0n;for(let a=0;a<o;a++){let s=e[a].width;i>=s&&(r+=BigInt(e[a].count)*f[i-s])}f[i]=r}let l=new Array(c+1);for(let i=0;i<=c;i++){let r=new Array(o+1),a=0n;r[0]=0n;for(let s=0;s<o;s++){let p=e[s].width;i>=p&&(a+=BigInt(e[s].count)*f[i-p]),r[s+1]=a}l[i]=r}let u={L:c,K:U(f[c]),a:f,off:l};return D.set(t,u),B.set(t,{counts:e.map(i=>BigInt(i.count)),widths:e.map(i=>i.width)}),u}function W(t){let n=B.get(t);return n===void 0&&(L(t),n=B.get(t)),n}function v(t,n){if(n===0)return new Uint8Array(0);let e=new Uint8Array(n),o=t.toString(16);o=o.padStart(n*2,\"0\");for(let c=0;c<n;c++)e[c]=parseInt(o.slice(c*2,c*2+2),16);return e}function E(t,n){if(t>=1n<<BigInt(8*n))throw new h(\"bad-value\");return v(t,n)}function O(t,n){if(n.length===0)throw new h(\"bad-length\");let e=L(t),o=t.classes,c=o.length,f=W(t).counts,l=W(t).widths,u=e.L,i=e.K,r=[],a=0n,s=0;for(let d=0;d<n.length;){let b=n.codePointAt(d);d+=b>65535?2:1;let w=-1,k=-1;for(let m=0;m<c;m++){let I=T(o[m],b);if(I>=0){w=m,k=I;break}}if(w<0)throw new h(\"invalid-char\");let A=s+l[w];if(A>u)throw new h(\"bad-length\");a=e.off[A][w]+a*f[w]+BigInt(k),s=A,s===u&&(r.push(E(a,i)),a=0n,s=0)}s>0&&r.push(E(a,U(e.a[s])));let p=0;for(let d of r)p+=d.length;let y=new Uint8Array(p),C=0;for(let d of r)y.set(d,C),C+=d.length;return y}var F=[\"W121P1V131U\",\"X57111211124231316191625261916251H2K29161827262I2OW12D2JP162G2a1226Ey39V625Rm34133311HH177P517P3123162113143A1V1M2113143N2B7t12D42226262C22s11c12k11323k111121219R46HAB1155a1LG144d2111G128162214W1211UTv2B1Eh19732\",\"WW2M4191317F1P511B5W1Gg1w1b117121531I1F22T48222M17113431G1H24O76422M17112122Y119A2311E9131M17121531I1F24C71B8222M17121531X134IB11633121132111232333CM1LLA8131N1G31Q312224A7A39131N1A1531U3124A12H9131f121G2431A4Q5I3O191127VA41Cm111C88Db1211151O111A11A125119A42W1C1B2R1111142314141414141C13O125n18161Db1c114KN443132734DC11A4e111512i11Y3No1Rc4142711142f1142X1142711142F1v1142Z25T3Q6s2262WK1S3v27IDJ329IED13Fq1W193A6A6B5A6v2752Y1115c2AVX113g125Bi14Q6B3v17t1h1A6A6Et2111111111131X1H81T9C3UDu1Me1NF3-15h12BB1L41612315i131B1I1SD1Y1X84w26m81151C3183212411183D17X281PY2131B12252311111114131716456m19124A2I1U3q114121N1115212G1212111M111A52222622222Y14m1464x12_7MBW5Xf11d33b31t42c82n3325j111512u181FN9717171717171717X1-2Y1Q141p2z7G1f16611351B111111111111111111111112111116212121212M12612C111111111111111111111112111116212121212M12437h1W32Ec29He28l11WCjaS3t19yAKl141AU4m2268m31i3O32813141N544A6u1Ao1QCOD1c18POU7l1ED1B471P1f1N3184A2V3o11132252111OG55C6262697171i149124p3814AszAN4n1aW2We6k821112A1111223eCX1hBIW22s18j13b22i11\"],R=\"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_\";function H(t){let n=[],e=0,o=()=>{let f=0,l=0;for(;;){let u=R.indexOf(t[e++]);if(u<32)return f+u*2**l;f+=(u-32)*2**l,l+=5}},c=0;for(;e<t.length;){let f=c+o(),l=o();n.push(f,l),c=f+l}return n}function x(t){let n=H(F[t]),e=0;for(let o=1;o<n.length;o+=2)e+=n[o];return{count:e,width:t+1,ranges:n}}var P={name:\"dense\",classes:[x(0),x(1),x(2)],L:1024};function g(){throw Error(\"utfpack: corrupt data\")}function N(t){let n=0,e=()=>{let r=0,a=1,s;do n>=t.length&&g(),s=t[n++],r+=(s&127)*a,a*=128;while(s>127);return r},o=r=>{r>t.length-n&&g()},c=new TextDecoder(\"utf-8\",{ignoreBOM:!0,fatal:!0}),f=r=>{try{return c.decode(r)}catch{return g()}},l=[],u=e();o(u);for(let r=u;r>0;r--){let a=e();o(a);let s=f(t.subarray(n,n+=a));l.push([s,e()])}let i={};for(let[r,a]of l){let s=Math.floor(a/2);o(s),Object.hasOwn(i,r)&&g();let p=t.subarray(n,n+=s);Object.defineProperty(i,r,{value:a%2?f(p):p.slice(),enumerable:!0,writable:!0,configurable:!0})}return n!==t.length&&g(),i}function S(t,n){if(typeof t!=\"string\"||t[0]!==n)throw new h(\"bad-format\");return t.slice(1)}async function j(t){let n=new Response(t).body.pipeThrough(new DecompressionStream(\"deflate-raw\"));return new Uint8Array(await new Response(n).arrayBuffer())}async function K(t){return N(await j(t))}async function e1(t){return K(O(P,S(t,\"C\")))}return{UtfpackError:h,unpack:e1}})();",
    "utfpack/lzma": "var utfpack=(()=>{\"use strict\";function F(e){let t=new Uint8Array(e.length),n=0,i=0,r=-1,a=0;for(let m of e){let f=m.charCodeAt(0);if(f<32||f>126||'\"<\\\\`'.includes(m))throw Error(\"utfpack: invalid character\");let w=f-32-+(f>34)-+(f>60)-+(f>92)-+(f>96);if(r<0)r=w;else{r+=w*91,n|=r<<i,i+=(r&8191)>88?13:14;do t[a++]=n&255,n>>=8,i-=8;while(i>7);r=-1}}return r>=0&&(t[a++]=(n|r<<i)&255),t.subarray(0,a)}function E(){throw Error(\"utfpack: corrupt data\")}function K(e){let t=0,n=()=>{let o=0,x=1,g;do t>=e.length&&E(),g=e[t++],o+=(g&127)*x,x*=128;while(g>127);return o},i=o=>{o>e.length-t&&E()},r=new TextDecoder(\"utf-8\",{ignoreBOM:!0,fatal:!0}),a=o=>{try{return r.decode(o)}catch{return E()}},m=[],f=n();i(f);for(let o=f;o>0;o--){let x=n();i(x);let g=a(e.subarray(t,t+=x));m.push([g,n()])}let w={};for(let[o,x]of m){let g=Math.floor(x/2);i(g),Object.hasOwn(w,o)&&E();let S=e.subarray(t,t+=g);Object.defineProperty(w,o,{value:x%2?a(S):S.slice(),enumerable:!0,writable:!0,configurable:!0})}return t!==e.length&&E(),w}var z=class extends Error{code;constructor(t,n){super(n??`utfpack: ${t}`),this.name=\"UtfpackError\",this.code=t}};function Z(e,t){if(typeof e!=\"string\"||e[0]!==t)throw new z(\"bad-format\");return e.slice(1)}var ct=\"utfpack: corrupt LZMA data\";function A(){throw new Error(ct)}function c(e){return new Uint16Array(e).fill(1024)}var L=class{src;pos;range;code;constructor(t){(t.length<5||t[0]!==0)&&A(),this.src=t,this.pos=5,this.range=4294967295,this.code=(t[1]<<24|t[2]<<16|t[3]<<8|t[4])>>>0}byte(){return this.pos>=this.src.length&&A(),this.src[this.pos++]}normalize(){this.range<16777216&&(this.range=this.range<<8>>>0,this.code=(this.code<<8|this.byte())>>>0)}bit(t,n){let i=t[n],r=(this.range>>>11)*i;return this.code<r?(this.range=r,t[n]=i+(2048-i>>5),this.normalize(),0):(this.range=this.range-r>>>0,this.code=this.code-r>>>0,t[n]=i-(i>>5),this.normalize(),1)}direct(t){let n=0;for(;t-- >0;)this.range>>>=1,this.code>=this.range?(this.code=this.code-this.range>>>0,n=n<<1|1):n<<=1,this.normalize();return n}};function v(e,t,n,i){let r=1;for(let a=0;a<i;a++)r=r<<1|e.bit(t,n+r);return r-(1<<i)}function $(e,t,n,i){let r=1,a=0;for(let m=0;m<i;m++){let f=e.bit(t,n+r);r=r<<1|f,a|=f<<m}return a}function q(e){e.length<13&&A();let t=e[0];t>=225&&A();let n=t%9,i=Math.floor(t/9)%5,r=Math.floor(t/45),a=(e[5]|e[6]<<8|e[7]<<16|e[8]<<24)>>>0,m=(e[9]|e[10]<<8|e[11]<<16|e[12]<<24)>>>0,f=!(a===4294967295&&m===4294967295),w=m*4294967296+a,o=new L(e.subarray(13)),x=c(192),g=c(12),S=c(12),I=c(12),J=c(12),N=c(192),Q=c(256),V=c(114),W=c(16),X=c(2),Y=c(128),_=c(128),tt=c(256),et=c(2),ot=c(128),nt=c(128),rt=c(256),B=c(768<<n+i),it=(1<<r)-1,st=(1<<i)-1,P=(y,b,M,h,C)=>o.bit(y,0)===0?v(o,b,C<<3,3):o.bit(y,1)===0?8+v(o,M,C<<3,3):16+v(o,h,0,8),d,D=!1;if(f)try{d=new Uint8Array(w)}catch{A()}else d=new Uint8Array(65536),D=!0;let u=0,G=y=>{if(u+y<=d.length)return;D||A();let b=d.length;for(;b<u+y;)b*=2;let M=new Uint8Array(b);M.set(d),d=M},s=0,p=0,R=0,U=0,O=0;for(;!(f&&u===w);){let y=u&it;if(o.bit(x,(s<<4)+y)===0){let h=u===0?0:d[u-1],k=(((u&st)<<n)+(h>>>8-n))*768,l=1;if(s<7)do l=l<<1|o.bit(B,k+l);while(l<256);else{p>=u&&A();let T=d[u-p-1];do{let H=T>>>7&1;T=T<<1&255;let j=o.bit(B,k+(1+H<<8)+l);if(l=l<<1|j,H!==j){for(;l<256;)l=l<<1|o.bit(B,k+l);break}}while(l<256)}G(1),d[u++]=l,s=s<4?0:s<10?s-3:s-6;continue}let b;if(o.bit(g,s)!==0){if(b=0,o.bit(S,s)===0)o.bit(N,(s<<4)+y)===0&&(s=s<7?9:11,b=1);else{let h;o.bit(I,s)===0?h=R:(o.bit(J,s)===0?h=U:(h=O,O=U),U=R),R=p,p=h}b===0&&(b=P(et,ot,nt,rt,y)+2,s=s<7?8:11)}else{O=U,U=R,R=p;let h=P(X,Y,_,tt,y);b=h+2,s=s<7?7:10;let C=h<4?h:3,k=v(o,Q,C<<6,6);if(k<4)p=k;else{let l=(k>>>1)-1;p=(2|k&1)*2**l,k<14?p+=$(o,V,p-k-1,l):(p+=o.direct(l-4)*16,p+=$(o,W,0,4))}if(p===4294967295){f&&u!==w&&A();break}}p>=u&&A(),G(b);let M=u-p-1;for(let h=0;h<b;h++)d[u++]=d[M++]}return D?d.slice(0,u):d}function ft(e){return K(q(F(Z(e,\"D\"))))}async function gt(e){return ft(e)}return{UtfpackError:z,unpack:gt,unpackSync:ft}})();",
    "utfpack/lzma-base64": "var utfpack=(()=>{\"use strict\";function C(){throw Error(\"utfpack: corrupt data\")}function F(e){let t=0,o=()=>{let n=0,b=1,m;do t>=e.length&&C(),m=e[t++],n+=(m&127)*b,b*=128;while(m>127);return n},s=n=>{n>e.length-t&&C()},c=new TextDecoder(\"utf-8\",{ignoreBOM:!0,fatal:!0}),d=n=>{try{return c.decode(n)}catch{return C()}},x=[],y=o();s(y);for(let n=y;n>0;n--){let b=o();s(b);let m=d(e.subarray(t,t+=b));x.push([m,o()])}let M={};for(let[n,b]of x){let m=Math.floor(b/2);s(m),Object.hasOwn(M,n)&&C();let S=e.subarray(t,t+=m);Object.defineProperty(M,n,{value:b%2?d(S):S.slice(),enumerable:!0,writable:!0,configurable:!0})}return t!==e.length&&C(),M}var E=class extends Error{code;constructor(t,o){super(o??`utfpack: ${t}`),this.name=\"UtfpackError\",this.code=t}};function K(e,t){if(typeof e!=\"string\"||e[0]!==t)throw new E(\"bad-format\");return e.slice(1)}function Z(e){return Uint8Array.from(atob(e),t=>t.charCodeAt(0))}var ct=\"utfpack: corrupt LZMA data\";function k(){throw new Error(ct)}function i(e){return new Uint16Array(e).fill(1024)}var P=class{src;pos;range;code;constructor(t){(t.length<5||t[0]!==0)&&k(),this.src=t,this.pos=5,this.range=4294967295,this.code=(t[1]<<24|t[2]<<16|t[3]<<8|t[4])>>>0}byte(){return this.pos>=this.src.length&&k(),this.src[this.pos++]}normalize(){this.range<16777216&&(this.range=this.range<<8>>>0,this.code=(this.code<<8|this.byte())>>>0)}bit(t,o){let s=t[o],c=(this.range>>>11)*s;return this.code<c?(this.range=c,t[o]=s+(2048-s>>5),this.normalize(),0):(this.range=this.range-c>>>0,this.code=this.code-c>>>0,t[o]=s-(s>>5),this.normalize(),1)}direct(t){let o=0;for(;t-- >0;)this.range>>>=1,this.code>=this.range?(this.code=this.code-this.range>>>0,o=o<<1|1):o<<=1,this.normalize();return o}};function B(e,t,o,s){let c=1;for(let d=0;d<s;d++)c=c<<1|e.bit(t,o+c);return c-(1<<s)}function $(e,t,o,s){let c=1,d=0;for(let x=0;x<s;x++){let y=e.bit(t,o+c);c=c<<1|y,d|=y<<x}return d}function q(e){e.length<13&&k();let t=e[0];t>=225&&k();let o=t%9,s=Math.floor(t/9)%5,c=Math.floor(t/45),d=(e[5]|e[6]<<8|e[7]<<16|e[8]<<24)>>>0,x=(e[9]|e[10]<<8|e[11]<<16|e[12]<<24)>>>0,y=!(d===4294967295&&x===4294967295),M=x*4294967296+d,n=new P(e.subarray(13)),b=i(192),m=i(12),S=i(12),I=i(12),J=i(12),N=i(192),Q=i(256),V=i(114),W=i(16),X=i(2),Y=i(128),_=i(128),tt=i(256),et=i(2),nt=i(128),ot=i(128),rt=i(256),O=i(768<<o+s),it=(1<<c)-1,st=(1<<s)-1,v=(w,h,R,l,z)=>n.bit(w,0)===0?B(n,h,z<<3,3):n.bit(w,1)===0?8+B(n,R,z<<3,3):16+B(n,l,0,8),p,D=!1;if(y)try{p=new Uint8Array(M)}catch{k()}else p=new Uint8Array(65536),D=!0;let a=0,G=w=>{if(a+w<=p.length)return;D||k();let h=p.length;for(;h<a+w;)h*=2;let R=new Uint8Array(h);R.set(p),p=R},r=0,u=0,A=0,U=0,T=0;for(;!(y&&a===M);){let w=a&it;if(n.bit(b,(r<<4)+w)===0){let l=a===0?0:p[a-1],g=(((a&st)<<o)+(l>>>8-o))*768,f=1;if(r<7)do f=f<<1|n.bit(O,g+f);while(f<256);else{u>=a&&k();let L=p[a-u-1];do{let j=L>>>7&1;L=L<<1&255;let H=n.bit(O,g+(1+j<<8)+f);if(f=f<<1|H,j!==H){for(;f<256;)f=f<<1|n.bit(O,g+f);break}}while(f<256)}G(1),p[a++]=f,r=r<4?0:r<10?r-3:r-6;continue}let h;if(n.bit(m,r)!==0){if(h=0,n.bit(S,r)===0)n.bit(N,(r<<4)+w)===0&&(r=r<7?9:11,h=1);else{let l;n.bit(I,r)===0?l=A:(n.bit(J,r)===0?l=U:(l=T,T=U),U=A),A=u,u=l}h===0&&(h=v(et,nt,ot,rt,w)+2,r=r<7?8:11)}else{T=U,U=A,A=u;let l=v(X,Y,_,tt,w);h=l+2,r=r<7?7:10;let z=l<4?l:3,g=B(n,Q,z<<6,6);if(g<4)u=g;else{let f=(g>>>1)-1;u=(2|g&1)*2**f,g<14?u+=$(n,V,u-g-1,f):(u+=n.direct(f-4)*16,u+=$(n,W,0,4))}if(u===4294967295){y&&a!==M&&k();break}}u>=a&&k(),G(h);let R=a-u-1;for(let l=0;l<h;l++)p[a++]=p[R++]}return D?p.slice(0,a):p}function ft(e){return F(q(Z(K(e,\"E\"))))}async function wt(e){return ft(e)}return{UtfpackError:E,unpack:wt,unpackSync:ft}})();",
    "utfpack/lzma-dense": "var utfpack=(()=>{\"use strict\";function W(){throw Error(\"utfpack: corrupt data\")}function Z(e){let t=0,n=()=>{let r=0,a=1,l;do t>=e.length&&W(),l=e[t++],r+=(l&127)*a,a*=128;while(l>127);return r},o=r=>{r>e.length-t&&W()},s=new TextDecoder(\"utf-8\",{ignoreBOM:!0,fatal:!0}),i=r=>{try{return s.decode(r)}catch{return W()}},c=[],u=n();o(u);for(let r=u;r>0;r--){let a=n();o(a);let l=i(e.subarray(t,t+=a));c.push([l,n()])}let f={};for(let[r,a]of c){let l=Math.floor(a/2);o(l),Object.hasOwn(f,r)&&W();let x=e.subarray(t,t+=l);Object.defineProperty(f,r,{value:a%2?i(x):x.slice(),enumerable:!0,writable:!0,configurable:!0})}return t!==e.length&&W(),f}var k=class extends Error{code;constructor(t,n){super(n??`utfpack: ${t}`),this.name=\"UtfpackError\",this.code=t}};var _=new WeakMap,H=new WeakMap,$=new WeakMap;function wt(e){return e.toString(2).length}function nt(e){return wt(e)-1>>3}function mt(e){let t=$.get(e);if(t===void 0){let n=e.length>>1;t=new Uint32Array(n+1);for(let o=0;o<n;o++)t[o+1]=t[o]+e[o*2+1];$.set(e,t)}return t}function bt(e,t){let n=e.ranges,o=mt(n),s=0,i=(n.length>>1)-1;for(;s<=i;){let c=s+i>>1,u=n[c*2],f=n[c*2+1];if(t<u)i=c-1;else if(t>=u+f)s=c+1;else return o[c]+(t-u)}return-1}function ot(e){let t=_.get(e);if(t!==void 0)return t;let n=e.classes,o=n.length,s=e.L,i=new Array(s+1);i[0]=1n;for(let f=1;f<=s;f++){let r=0n;for(let a=0;a<o;a++){let l=n[a].width;f>=l&&(r+=BigInt(n[a].count)*i[f-l])}i[f]=r}let c=new Array(s+1);for(let f=0;f<=s;f++){let r=new Array(o+1),a=0n;r[0]=0n;for(let l=0;l<o;l++){let x=n[l].width;f>=x&&(a+=BigInt(n[l].count)*i[f-x]),r[l+1]=a}c[f]=r}let u={L:s,K:nt(i[s]),a:i,off:c};return _.set(e,u),H.set(e,{counts:n.map(f=>BigInt(f.count)),widths:n.map(f=>f.width)}),u}function tt(e){let t=H.get(e);return t===void 0&&(ot(e),t=H.get(e)),t}function At(e,t){if(t===0)return new Uint8Array(0);let n=new Uint8Array(t),o=e.toString(16);o=o.padStart(t*2,\"0\");for(let s=0;s<t;s++)n[s]=parseInt(o.slice(s*2,s*2+2),16);return n}function et(e,t){if(e>=1n<<BigInt(8*t))throw new k(\"bad-value\");return At(e,t)}function rt(e,t){if(t.length===0)throw new k(\"bad-length\");let n=ot(e),o=e.classes,s=o.length,i=tt(e).counts,c=tt(e).widths,u=n.L,f=n.K,r=[],a=0n,l=0;for(let y=0;y<t.length;){let T=t.codePointAt(y);y+=T>65535?2:1;let I=-1,G=-1;for(let U=0;U<s;U++){let v=bt(o[U],T);if(v>=0){I=U,G=v;break}}if(I<0)throw new k(\"invalid-char\");let D=l+c[I];if(D>u)throw new k(\"bad-length\");a=n.off[D][I]+a*i[I]+BigInt(G),l=D,l===u&&(r.push(et(a,f)),a=0n,l=0)}l>0&&r.push(et(a,nt(n.a[l])));let x=0;for(let y of r)x+=y.length;let O=new Uint8Array(x),R=0;for(let y of r)O.set(y,R),R+=y.length;return O}function st(e,t){if(typeof e!=\"string\"||e[0]!==t)throw new k(\"bad-format\");return e.slice(1)}var xt=[\"W121P1V131U\",\"X57111211124231316191625261916251H2K29161827262I2OW12D2JP162G2a1226Ey39V625Rm34133311HH177P517P3123162113143A1V1M2113143N2B7t12D42226262C22s11c12k11323k111121219R46HAB1155a1LG144d2111G128162214W1211UTv2B1Eh19732\",\"WW2M4191317F1P511B5W1Gg1w1b117121531I1F22T48222M17113431G1H24O76422M17112122Y119A2311E9131M17121531I1F24C71B8222M17121531X134IB11633121132111232333CM1LLA8131N1G31Q312224A7A39131N1A1531U3124A12H9131f121G2431A4Q5I3O191127VA41Cm111C88Db1211151O111A11A125119A42W1C1B2R1111142314141414141C13O125n18161Db1c114KN443132734DC11A4e111512i11Y3No1Rc4142711142f1142X1142711142F1v1142Z25T3Q6s2262WK1S3v27IDJ329IED13Fq1W193A6A6B5A6v2752Y1115c2AVX113g125Bi14Q6B3v17t1h1A6A6Et2111111111131X1H81T9C3UDu1Me1NF3-15h12BB1L41612315i131B1I1SD1Y1X84w26m81151C3183212411183D17X281PY2131B12252311111114131716456m19124A2I1U3q114121N1115212G1212111M111A52222622222Y14m1464x12_7MBW5Xf11d33b31t42c82n3325j111512u181FN9717171717171717X1-2Y1Q141p2z7G1f16611351B111111111111111111111112111116212121212M12612C111111111111111111111112111116212121212M12437h1W32Ec29He28l11WCjaS3t19yAKl141AU4m2268m31i3O32813141N544A6u1Ao1QCOD1c18POU7l1ED1B471P1f1N3184A2V3o11132252111OG55C6262697171i149124p3814AszAN4n1aW2We6k821112A1111223eCX1hBIW22s18j13b22i11\"],yt=\"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_\";function Bt(e){let t=[],n=0,o=()=>{let i=0,c=0;for(;;){let u=yt.indexOf(e[n++]);if(u<32)return i+u*2**c;i+=(u-32)*2**c,c+=5}},s=0;for(;n<e.length;){let i=s+o(),c=o();t.push(i,c),s=i+c}return t}function j(e){let t=Bt(xt[e]),n=0;for(let o=1;o<t.length;o+=2)n+=t[o];return{count:n,width:e+1,ranges:t}}var it={name:\"dense\",classes:[j(0),j(1),j(2)],L:1024};var Ct=\"utfpack: corrupt LZMA data\";function M(){throw new Error(Ct)}function p(e){return new Uint16Array(e).fill(1024)}var Y=class{src;pos;range;code;constructor(t){(t.length<5||t[0]!==0)&&M(),this.src=t,this.pos=5,this.range=4294967295,this.code=(t[1]<<24|t[2]<<16|t[3]<<8|t[4])>>>0}byte(){return this.pos>=this.src.length&&M(),this.src[this.pos++]}normalize(){this.range<16777216&&(this.range=this.range<<8>>>0,this.code=(this.code<<8|this.byte())>>>0)}bit(t,n){let o=t[n],s=(this.range>>>11)*o;return this.code<s?(this.range=s,t[n]=o+(2048-o>>5),this.normalize(),0):(this.range=this.range-s>>>0,this.code=this.code-s>>>0,t[n]=o-(o>>5),this.normalize(),1)}direct(t){let n=0;for(;t-- >0;)this.range>>>=1,this.code>=this.range?(this.code=this.code-this.range>>>0,n=n<<1|1):n<<=1,this.normalize();return n}};function N(e,t,n,o){let s=1;for(let i=0;i<o;i++)s=s<<1|e.bit(t,n+s);return s-(1<<o)}function ct(e,t,n,o){let s=1,i=0;for(let c=0;c<o;c++){let u=e.bit(t,n+s);s=s<<1|u,i|=u<<c}return i}function ft(e){e.length<13&&M();let t=e[0];t>=225&&M();let n=t%9,o=Math.floor(t/9)%5,s=Math.floor(t/45),i=(e[5]|e[6]<<8|e[7]<<16|e[8]<<24)>>>0,c=(e[9]|e[10]<<8|e[11]<<16|e[12]<<24)>>>0,u=!(i===4294967295&&c===4294967295),f=c*4294967296+i,r=new Y(e.subarray(13)),a=p(192),l=p(12),x=p(12),O=p(12),R=p(12),y=p(192),T=p(256),I=p(114),G=p(16),D=p(2),U=p(128),v=p(128),lt=p(256),at=p(2),ut=p(128),ht=p(128),pt=p(256),K=p(768<<n+o),dt=(1<<s)-1,gt=(1<<o)-1,Q=(B,A,L,w,P)=>r.bit(B,0)===0?N(r,A,P<<3,3):r.bit(B,1)===0?8+N(r,L,P<<3,3):16+N(r,w,0,8),b,X=!1;if(u)try{b=new Uint8Array(f)}catch{M()}else b=new Uint8Array(65536),X=!0;let g=0,V=B=>{if(g+B<=b.length)return;X||M();let A=b.length;for(;A<g+B;)A*=2;let L=new Uint8Array(A);L.set(b),b=L},h=0,m=0,S=0,E=0,z=0;for(;!(u&&g===f);){let B=g&dt;if(r.bit(a,(h<<4)+B)===0){let w=g===0?0:b[g-1],C=(((g&gt)<<n)+(w>>>8-n))*768,d=1;if(h<7)do d=d<<1|r.bit(K,C+d);while(d<256);else{m>=g&&M();let F=b[g-m-1];do{let q=F>>>7&1;F=F<<1&255;let J=r.bit(K,C+(1+q<<8)+d);if(d=d<<1|J,q!==J){for(;d<256;)d=d<<1|r.bit(K,C+d);break}}while(d<256)}V(1),b[g++]=d,h=h<4?0:h<10?h-3:h-6;continue}let A;if(r.bit(l,h)!==0){if(A=0,r.bit(x,h)===0)r.bit(y,(h<<4)+B)===0&&(h=h<7?9:11,A=1);else{let w;r.bit(O,h)===0?w=S:(r.bit(R,h)===0?w=E:(w=z,z=E),E=S),S=m,m=w}A===0&&(A=Q(at,ut,ht,pt,B)+2,h=h<7?8:11)}else{z=E,E=S,S=m;let w=Q(D,U,v,lt,B);A=w+2,h=h<7?7:10;let P=w<4?w:3,C=N(r,T,P<<6,6);if(C<4)m=C;else{let d=(C>>>1)-1;m=(2|C&1)*2**d,C<14?m+=ct(r,I,m-C-1,d):(m+=r.direct(d-4)*16,m+=ct(r,G,0,4))}if(m===4294967295){u&&g!==f&&M();break}}m>=g&&M(),V(A);let L=g-m-1;for(let w=0;w<A;w++)b[g++]=b[L++]}return X?b.slice(0,g):b}function kt(e){return Z(ft(rt(it,st(e,\"F\"))))}async function vt(e){return kt(e)}return{UtfpackError:k,unpack:vt,unpackSync:kt}})();",
}

_GLOBAL_PREFIX = 'var utfpack='
_ENTRIES = tuple(DECODER_BYTES)
_CODECS = ('deflate', 'lzma')
_FORMATS = ('base91', 'base64', 'dense')
# The first character of a string: _MARKERS[codec index * 3 + format index].
_MARKERS = 'ABCDEF'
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
    # built-in objects and functions of JavaScript and of the browser, which an
    # assignment would replace for the whole page (including the decoder)
    'Object', 'Function', 'Array', 'Number', 'String', 'Boolean', 'Symbol',
    'BigInt', 'Math', 'JSON', 'Reflect', 'Proxy', 'Promise', 'Date', 'RegExp',
    'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError',
    'EvalError', 'URIError', 'AggregateError', 'Map', 'Set', 'WeakMap',
    'WeakSet', 'WeakRef', 'FinalizationRegistry', 'ArrayBuffer',
    'SharedArrayBuffer', 'DataView', 'Atomics', 'Int8Array', 'Uint8Array',
    'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array',
    'Uint32Array', 'Float16Array', 'Float32Array', 'Float64Array',
    'BigInt64Array', 'BigUint64Array', 'Intl', 'Iterator', 'isFinite', 'isNaN',
    'parseFloat', 'parseInt', 'encodeURI', 'encodeURIComponent', 'decodeURI',
    'decodeURIComponent', 'escape', 'unescape', 'console', 'fetch', 'Response',
    'Request', 'Headers', 'URL', 'URLSearchParams', 'TextDecoder', 'TextEncoder',
    'DecompressionStream', 'CompressionStream', 'ReadableStream',
    'WritableStream', 'TransformStream', 'Blob', 'File', 'FileReader', 'atob',
    'btoa', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
    'queueMicrotask', 'structuredClone', 'requestAnimationFrame', 'alert',
    'confirm', 'prompt', 'open', 'close', 'print', 'postMessage', 'event',
    'external', 'module', 'require', 'exports', 'define',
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
    return base64.b64encode(bytes(data)).decode('ascii')


# ------------------------------------------------------------------ dense
#
# Enumerative coding over three character classes (1, 2 and 3 UTF-8 bytes
# wide) in blocks of L = 1024 bytes of output; the same profile as `dense` in
# src/profiles.ts.

# The table is DENSE_TABLE in src/profiles.ts, derived by
# scripts/dense-alphabet.py. Each class is a list of ranges: the gap from the
# end of the previous range, then the length, each a little-endian base-32
# number whose digits of 32 or more are followed by more digits.
_DENSE_TABLE = (
    "W121P1V131U",
    "X57111211124231316191625261916251H2K29161827262I2OW12D2JP162G2a1226Ey39V625Rm34133311HH177P517P3123162113143A1V1M2113143N2B7t12D42226262C22s11c12k11323k111121219R46HAB1155a1LG144d2111G128162214W1211UTv2B1Eh19732",
    "WW2M4191317F1P511B5W1Gg1w1b117121531I1F22T48222M17113431G1H24O76422M17112122Y119A2311E9131M17121531I1F24C71B8222M17121531X134IB11633121132111232333CM1LLA8131N1G31Q312224A7A39131N1A1531U3124A12H9131f121G2431A4Q5I3O191127VA41Cm111C88Db1211151O111A11A125119A42W1C1B2R1111142314141414141C13O125n18161Db1c114KN443132734DC11A4e111512i11Y3No1Rc4142711142f1142X1142711142F1v1142Z25T3Q6s2262WK1S3v27IDJ329IED13Fq1W193A6A6B5A6v2752Y1115c2AVX113g125Bi14Q6B3v17t1h1A6A6Et2111111111131X1H81T9C3UDu1Me1NF3-15h12BB1L41612315i131B1I1SD1Y1X84w26m81151C3183212411183D17X281PY2131B12252311111114131716456m19124A2I1U3q114121N1115212G1212111M111A52222622222Y14m1464x12_7MBW5Xf11d33b31t42c82n3325j111512u181FN9717171717171717X1-2Y1Q141p2z7G1f16611351B111111111111111111111112111116212121212M12612C111111111111111111111112111116212121212M12437h1W32Ec29He28l11WCjaS3t19yAKl141AU4m2268m31i3O32813141N544A6u1Ao1QCOD1c18POU7l1ED1B471P1f1N3184A2V3o11132252111OG55C6262697171i149124p3814AszAN4n1aW2We6k821112A1111223eCX1hBIW22s18j13b22i11",
)
_DENSE_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_"


def _expand_table(s):
    ranges = []
    pos = [0]

    def number():
        n = 0
        shift = 0
        while True:
            d = _DENSE_DIGITS.index(s[pos[0]])
            pos[0] += 1
            if d < 32:
                return n + (d << shift)
            n += (d - 32) << shift
            shift += 5

    end = 0
    while pos[0] < len(s):
        start = end + number()
        length = number()
        ranges.append((start, length))
        end = start + length
    return ranges


_DENSE_RANGES = tuple(_expand_table(t) for t in _DENSE_TABLE)
_DENSE_COUNTS = tuple(sum(length for _, length in r) for r in _DENSE_RANGES)
_DENSE_WIDTHS = (1, 2, 3)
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
            for start, length in ranges:
                table.extend(chr(start + k) for k in range(length))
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


def _encode_format(data, codec, fmt):
    # the marker of the codec and format, then the encoded bytes
    marker = _MARKERS[_CODECS.index(codec) * 3 + _FORMATS.index(fmt)]
    if fmt == 'base91':
        return marker + encode_base91(data)
    if fmt == 'base64':
        return marker + encode_base64(data)
    return marker + encode_dense(data)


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
    # UTF-16 code unit order of the names, the same order as the Node packer.
    entries.sort(key=lambda item: _utf16_key(item[0]))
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
    # the package entry of the decoder for one codec and format
    if codec == 'deflate':
        return 'utfpack/' + fmt
    return 'utfpack/lzma' if fmt == 'base91' else 'utfpack/lzma-' + fmt


def _decoder_size(table, entry):
    if entry not in table:
        raise _error('no decoder size for %s' % entry)
    return table[entry]


def _validate_options(codec, fmt, emit_mode='module'):
    if codec not in ('auto',) + _CODECS:
        raise _error('unknown codec: %s' % (codec,))
    if fmt not in ('auto',) + _FORMATS:
        raise _error('unknown format: %s' % (fmt,))
    if emit_mode not in _EMIT_MODES:
        raise _error('unknown emit mode: %s' % (emit_mode,))


def _candidates(codec, fmt, ascii_only):
    if codec == 'auto':
        codecs = ['deflate'] + (['lzma'] if lzma is not None else [])
    else:
        codecs = [codec]
    formats = list(_FORMATS) if fmt == 'auto' else [fmt]
    if ascii_only and fmt == 'dense':
        raise _error('ascii cannot be combined with the dense format')
    allow_dense = not ascii_only
    return codecs, formats, allow_dense


def _select(containers, codec, fmt, ascii_only, table, embed_decoder):
    # Encode every container with each allowed codec and format and keep the
    # smallest candidate: the sum of the strings in UTF-8 bytes, plus the
    # decoder of the entry with embed_decoder.  The first candidate wins a tie.
    codecs, formats, allow_dense = _candidates(codec, fmt, ascii_only)
    best = None
    for c in codecs:
        # compress once per container and codec (not once per format)
        data = [_compress(container, c) for container in containers]
        for f in formats:
            if f == 'dense' and not allow_dense:
                continue
            entry = _entry_of(c, f)
            strings = [_encode_format(d, c, f) for d in data]
            size = _decoder_size(table, entry) if embed_decoder else 0
            for s in strings:
                size += len(s.encode('utf-8'))
            if best is None or size < best['size']:
                best = {'codec': c, 'format': f, 'entry': entry,
                        'strings': strings, 'size': size}
    if best is None:
        raise _error('no candidate format')
    return best


def pack(files, codec='auto', format='auto', ascii=False, emit='module',
         embed_decoder=False):
    """Pack `files` (name -> str or bytes) into one string.

    ascii=True leaves the dense format out, so the string is printable ASCII.
    By default the output is data only, the page loads a decoder itself, and
    the smallest string (in UTF-8 bytes) is chosen.  embed_decoder=True says
    the decoder of the chosen format goes into the output or the bundle:
    `emit` 'script' and 'html' then add GLOBAL_DECODER_BYTES to each
    candidate, 'module' and 'string' DECODER_BYTES.

    Returns {'string', 'codec', 'format', 'entry', 'module'}; 'entry' is the
    package entry of the decoder for this codec and format alone.
    """
    _validate_options(codec, format, emit)
    table = GLOBAL_DECODER_BYTES if emit in ('script', 'html') \
        else DECODER_BYTES
    container = pack_container(_prepare_entries(files))
    best = _select([container], codec, format, ascii, table, embed_decoder)
    string = best['strings'][0]
    return {
        'string': string,
        'codec': best['codec'],
        'format': best['format'],
        'entry': best['entry'],
        'module': _module_text(string,
                               best['entry'] if embed_decoder else None),
    }


def pack_scenes(scenes, codec='auto', format='auto', ascii=False,
                emit='script', embed_decoder=False):
    """Pack several scenes (name -> files) with one shared codec and format.

    Returns {'codec', 'format', 'entry', 'strings'} where strings maps each
    scene name to its string.  Scenes are always rendered as script or html, so
    with embed_decoder=True the candidates count GLOBAL_DECODER_BYTES (`emit`
    is accepted for symmetry with pack()).
    """
    _validate_options(codec, format, emit)
    names = list(scenes)
    if not names:
        raise _error('no scenes')
    for n in names:
        if not scenes[n]:
            raise _error('empty scene: %s' % (n,))
    containers = [pack_container(_prepare_entries(scenes[n])) for n in names]
    best = _select(containers, codec, format, ascii, GLOBAL_DECODER_BYTES,
                   embed_decoder)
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


def decoder_sri(entry):
    """`sha384-<base64>` of the classic decoder of an entry (UTF-8); equals the
    value in dist/cdn/sri.json for `<name>.js`, whatever host serves the file."""
    digest = hashlib.sha384(decoder_script(entry).encode('utf-8')).digest()
    return 'sha384-' + base64.b64encode(digest).decode('ascii')


_INLINE_SCRIPT = re.compile(r'<script>(.*?)</script>', re.S)


def csp_hashes(html):
    """The CSP source expressions ("'sha256-...'") of the inline scripts in an
    html output, in order."""
    return ["'sha256-%s'" % base64.b64encode(
        hashlib.sha256(body.encode('utf-8')).digest()).decode('ascii')
        for body in _INLINE_SCRIPT.findall(html)]


def _module_text(string, entry=None):
    # data only, or with `entry` a module that imports that package entry
    if entry is None:
        return 'export default %s;\n' % _json_string(string)
    return 'import{unpack}from%s;export default unpack(%s);\n' % (
        _json_string(entry), _json_string(string))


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
         embed_decoder=False):
    """Render a pack() result as 'module', 'string', 'script' or 'html'.

    The output is data only: 'module' is `export default "<string>";`,
    'script' and 'html' hold the data script that calls the decoder global,
    which the page loads before it.  embed_decoder=True puts the decoder of
    the chosen format into the output: 'script' and 'html' start with the
    inline classic decoder, 'module' imports the package entry
    ('utfpack/lzma') for a bundler and exports the unpacked data.
    """
    if mode not in _EMIT_MODES:
        raise _error('unknown emit mode: %s' % (mode,))
    embed = bool(embed_decoder)
    if mode == 'module':
        return _module_text(result['string'],
                            result['entry'] if embed else None)
    if mode == 'string':
        return result['string']
    name = 'utfpackData' if name is None else name
    _check_identifier(name, 'name')
    global_name, sync = _check_emit_options(
        result['codec'], global_name, sync)
    _check_not_global(name, global_name, 'name')
    prefix = _decoder_prefix(result['entry'], mode, global_name) \
        if embed else ''
    return prefix + _emit_text(result['string'], mode, name, global_name, sync)


def emit_scenes(result, mode, global_name='utfpack', sync=False,
                embed_decoder=False):
    """Render a pack_scenes() result: one data script per scene (mode 'script'
    or 'html'), after the inline decoder with embed_decoder=True."""
    if mode not in ('script', 'html'):
        raise _error('unknown emit mode: %s' % (mode,))
    global_name, sync = _check_emit_options(
        result['codec'], global_name, sync)
    names = list(result['strings'])
    for name in names:
        _check_identifier(name, 'scene name')
        _check_not_global(name, global_name, 'scene name')
    out = [_decoder_prefix(result['entry'], mode, global_name)
           if embed_decoder else '']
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


def _file_id(path):
    try:
        stat = os.stat(path)
    except OSError:
        return None
    return (stat.st_dev, stat.st_ino)


def _make_exclude(output):
    # The output file, so that a later run does not pack its own output. The
    # device and inode also catch symlinks and case-insensitive paths.
    if output is None:
        return None
    return (os.path.abspath(output), _file_id(output))


def _is_excluded(path, exclude):
    if exclude is None:
        return False
    if os.path.abspath(path) == exclude[0]:
        return True
    return exclude[1] is not None and _file_id(path) == exclude[1]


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
            if not _is_excluded(path, exclude):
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
            if _is_excluded(absolute, exclude):
                _fail('the output file is also an input: %s' % given)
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
    # --sync works for lzma strings only: for script / html output a missing
    # --codec becomes lzma, and deflate with --sync is refused before packing.
    # With module / string output --sync is not used.
    sync = script_output and args.sync
    codec = args.codec if args.codec is not None \
        else ('lzma' if sync else 'auto')
    if sync and codec == 'deflate':
        _fail('--sync needs the lzma codec')
    return codec


def _check_output_args(args, mode):
    # same rules as the Node CLI
    if args.csp and mode != 'html':
        _fail('--csp needs --emit html, not %s' % mode)
    if args.ascii and args.format == 'dense':
        _fail('--ascii cannot be combined with --format dense')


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
    _check_output_args(args, emit_mode)

    exclude = _make_exclude(output)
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
                         ascii=args.ascii, emit=emit_mode,
                         embed_decoder=args.embed_decoder)
    content = emit_scenes(result, emit_mode, global_name=args.global_name,
                          sync=args.sync, embed_decoder=args.embed_decoder)
    _write_output(output, content)

    decoder_bytes = GLOBAL_DECODER_BYTES[result['entry']] \
        if args.embed_decoder else 0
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
    codec = _pack_codec(args, script_output)
    _check_output_args(args, mode)
    # --name and --global are used (and checked) for script and html only
    name = args.name if args.name is not None else 'utfpackData'
    global_name = args.global_name if args.global_name is not None \
        else 'utfpack'
    if script_output:
        _check_identifier(name, '--name')
        _check_identifier(global_name, '--global')
        _check_not_global(name, global_name, '--name')

    files = _collect(args.paths, args.base, _make_exclude(output))
    if not files:
        _fail('no files to pack')
    result = pack(dict(files), codec=codec, format=args.format,
                  ascii=args.ascii, emit=mode,
                  embed_decoder=args.embed_decoder)
    content = emit(result, mode, name=name, global_name=global_name,
                   sync=args.sync, embed_decoder=args.embed_decoder)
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
        epilog=('Notes: deflate uses zlib level 9. The "as-is" size on stderr '
                'is not minified.'),
        allow_abbrev=False,
    )
    parser.add_argument('--version', action='version', version=VERSION)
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
    parser.add_argument('--ascii', action='store_true',
                        help='leave out the dense format, so the output is '
                             'printable ASCII')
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
    parser.add_argument('--embed-decoder', action='store_true',
                        help='put the decoder of the chosen format into the '
                             'output and count its size when choosing (script '
                             'and html: the inline decoder; module: an import '
                             'of the package entry for a bundler)')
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
