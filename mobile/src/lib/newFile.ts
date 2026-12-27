// 新建文件时，名字和类型怎么拼成文件名。

/** 面板上能直接选的类型。其他类型把扩展名写进名字里。 */
export const FILE_TYPES = ["txt", "csv", "json", "yaml", "html", "py", "js", "sh", "sql"];

const BINARY = /\.(png|jpe?g|gif|webp|bmp|avif|ico|heic|pdf|docx?|xlsx?|pptx?|zip|rar|7z|gz|mp3|m4a|wav|mp4|mov)$/i;

/** 名字里自己写的扩展名，小写。“1.2 版”“v1.2”里的点不算。 */
export const typedExtension = (name: string) => /[^.]\.([a-z][a-z0-9]{0,9})$/i.exec(name.trim())?.[1].toLowerCase() ?? "";

/** 名字里写了扩展名就照写的来，否则加上选中的类型。 */
export const fullFileName = (name: string, type: string) =>
  typedExtension(name) ? name.trim() : `${name.trim()}.${type}`;

/** 图片、文档这些不是文本，建一个空的也打不开。 */
export const isBinaryName = (name: string) => BINARY.test(name);
