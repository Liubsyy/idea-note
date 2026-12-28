import assert from "node:assert/strict";
import { test } from "node:test";
import { folderFileUrl, folderReference, refusedName } from "../src/lib/share/folder.ts";
import { checkedKey, expiryOf, serviceUrl, sizeText } from "../src/lib/share/service.ts";
import { redactSecrets, replaceResources, resourceReferences, stripHtmlComments } from "../src/renderer/snapshot.ts";

test("分享服务只收 HTTPS 的根地址", () => {
  assert.equal(serviceUrl(" https://share.example.com/ "), "https://share.example.com");
  assert.equal(serviceUrl("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
  for (const bad of ["", "share.example.com", "http://share.example.com", "https://a:b@share.example.com", "https://share.example.com/x", "https://share.example.com/?a=1"])
    assert.throws(() => serviceUrl(bad), undefined, bad);
  assert.equal(checkedKey(" inshare_abc\n"), "inshare_abc");
  assert.throws(() => checkedKey("密钥"));
});

test("有效期", () => {
  assert.equal(expiryOf(0, 1000, 5), null);
  assert.equal(expiryOf(-1, 1000, 5), 5);
  assert.equal(expiryOf(1, 1000, null), 86_401_000);
  assert.equal(sizeText(10), "1 KB");
  assert.equal(sizeText(3 * 1024 * 1024), "3.0 MB");
});

test("公开的内容里没有密文和注释，附件换成新地址", () => {
  const note = "正文 <!-- 私下说的 -->\n\n```secret {id=b1, v=1, key=k1, alg=xchacha20poly1305}\nQUJDREVGR0g=\n```\n\n![](<图 1.png>)\n";
  const { markdown, removed } = stripHtmlComments(redactSecrets(note));
  assert.equal(removed, 1);
  assert.ok(!markdown.includes("QUJD") && !markdown.includes("私下") && markdown.includes("加密内容未公开"));
  const refs = resourceReferences(markdown);
  assert.deepEqual(refs.map((r) => r.source), ["图 1.png"]);
  assert.ok(replaceResources(markdown, refs, new Map([["图 1.png", "/api/x"]])).includes("(</api/x>)"));
});

test("文件夹里笔记的引用，对应到分享里的那一项", () => {
  assert.deepEqual(folderReference("工作/周会.md", "../%E5%9B%BE/a.png"), { path: "图/a.png", suffix: "" });
  assert.deepEqual(folderReference("工作/周会.md", "./甲.md#标题"), { path: "工作/甲.md", suffix: "#标题" });
  for (const outside of ["../../a.png", "/etc/hosts", "https://a.b/c", "file:///x", "#标题"])
    assert.equal(folderReference("工作/周会.md", outside), null, outside);
  assert.equal(folderFileUrl("id", "工作/甲.md", "#标题"), `/share/id?file=${encodeURIComponent("工作/甲.md")}#标题`);
  assert.ok(refusedName("a:b.md") && !refusedName("工作/甲 1.md"));
});
