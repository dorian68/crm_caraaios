import "server-only";
import sanitizeHtml from "sanitize-html";
import { convert } from "html-to-text";

const size = /^(?:0|\d+(?:\.\d+)?(?:px|pt|em|rem|%))$/;
const spacing = /^(?:(?:0|\d+(?:\.\d+)?(?:px|pt|em|rem|%))\s*){1,4}$/;
const color = /^(?:#[\da-f]{3,8}|[a-z]+|rgba?\([\d\s.,%]+\))$/i;
const border = /^(?:0|none|\d+(?:\.\d+)?(?:px|pt)\s+(?:solid|dashed|dotted)\s+(?:#[\da-f]{3,8}|[a-z]+))$/i;

/** Keep Gmail's typography, tables, links and logos without executable HTML or CSS. */
export function cleanGmailSignature(value: string) {
  const html = sanitizeHtml(value,{
    allowedTags:["div","p","span","br","a","img","b","strong","i","em","u","s","small","font","hr","table","thead","tbody","tfoot","tr","td","th","ul","ol","li"],
    allowedAttributes:{
      "*":["style","dir","title"], a:["href","target","rel"],
      img:["src","alt","width","height"], font:["face","size","color"],
      table:["width","height","cellpadding","cellspacing","border","role"],
      td:["colspan","rowspan","width","height","align","valign"], th:["colspan","rowspan","width","height","align","valign"]
    },
    allowedSchemes:["https","http","mailto","tel"],
    allowedSchemesByTag:{img:["https","http","data"]},allowProtocolRelative:false,
    allowedStyles:{"*":{
      color:[color],"background-color":[color],"font-family":[/^[a-z\d\s,'"_-]+$/i],
      "font-size":[size],"font-weight":[/^(?:normal|bold|[1-9]00)$/],"font-style":[/^(?:normal|italic|oblique)$/],
      "line-height":[/^(?:normal|\d+(?:\.\d+)?(?:px|pt|em|rem|%)?)$/],
      "text-decoration":[/^(?:none|underline|line-through)$/],"text-align":[/^(?:left|right|center|justify)$/],
      "vertical-align":[/^(?:top|middle|bottom|baseline)$/],"white-space":[/^(?:normal|pre-wrap|nowrap)$/],
      width:[size],height:[size],"max-width":[size],"max-height":[size],"min-width":[size],
      margin:[spacing],"margin-top":[size],"margin-right":[size],"margin-bottom":[size],"margin-left":[size],
      padding:[spacing],"padding-top":[size],"padding-right":[size],"padding-bottom":[size],"padding-left":[size],
      border:[border],"border-top":[border],"border-right":[border],"border-bottom":[border],"border-left":[border],
      "border-collapse":[/^(?:collapse|separate)$/],"border-spacing":[spacing],display:[/^(?:block|inline|inline-block|table|table-cell)$/]
    }},
    transformTags:{a:(_tag,attributes)=>({tagName:"a",attribs:{...attributes,target:"_blank",rel:"noopener noreferrer"}})},
    exclusiveFilter:(frame)=>frame.tag === "img" && Boolean(frame.attribs.src?.startsWith("data:")
      && !/^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z\d+/=\s]+$/i.test(frame.attribs.src))
  }).trim();
  const text = convert(html,{wordwrap:false,selectors:[
    {selector:"a",options:{hideLinkHrefIfSameAsText:true,linkBrackets:false}},
    {selector:"img",format:"skip"}
  ]}).trim();
  return {html,text};
}
