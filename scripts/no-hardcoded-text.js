// Luật lint W10 (FR-M1-07): chữ hiển thị trong mã web phải lấy từ tệp ngôn ngữ.
//
// Mặc định là chặn: câu từ hai chữ trở lên bị báo ở mọi vị trí, trừ các ngữ cảnh kỹ thuật ở `isTechnicalPlace`.
// Chữ có dấu tiếng Việt thì chặn cả một từ, không có ngoại lệ.
// Một từ không dấu không tự cho biết có hiện ra màn hay không, nên chỉ xét ở nơi nhận chữ hiển thị (nội dung JSX,
// thuộc tính, trường, biến, lời gọi đặt thông báo): duyệt mọi giá trị mà biểu thức ở đó có thể trả về.

const LETTER = /\p{L}/u;
const VIETNAMESE =
  /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/iu;
/** Khoảng trắng đứng cạnh một từ có hai chữ cái liền nhau: `No e-mail`, `10 files`, `' at '`. */
const PROSE = /\p{L}{2}\S*\s|\s\S*\p{L}{2}/u;
/** Thuộc tính nhận danh sách mã cách nhau bằng khoảng trắng: lớp CSS, `id` của phần tử khác. */
const CODE_LIST = /^(className|aria-(controls|describedby|details|errormessage|flowto|labelledby|owns))$/;
/** Trường CSS nhận nhiều từ: `1px solid …`, `background-color …`, tên phông. */
const CSS_NAME =
  /^(border|outline|transition|animation|transform|font|grid|flex|background|boxShadow|margin|padding|inset|willChange)/;
/** Tên nơi nhận chữ hiển thị, xét ở cuối tên: `label`, `submitLabel`, `emptyMessage`, `aria-label`. */
const TEXT_NAME =
  /(^|[a-z-])(label|title|message|placeholder|description|header|heading|text|caption|tooltip|help|hint|summary|notice|error|alt|content|legend|alert|default-value)$/;
/** Lời gọi đặt thông báo: `setErrorMessage('…')`. */
const TEXT_SETTER = /^(set|show)[A-Z]\w*$/;
/**
 * Mã màu, mã nghiệp vụ (`STALE_VERSION`), khóa ngôn ngữ và định danh (`mailbox:list.title`, `invalidDate`): một từ
 * liền, mở đầu bằng chữ thường. Chỉ miễn ở trường, biến và lời gọi, nơi hay chứa mã. Nội dung và thuộc tính JSX đưa
 * thẳng ra màn nên không miễn.
 */
const TECHNICAL = [/^#[0-9a-f]{3,8}$/i, /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/, /^[.:]?[a-z][\w:.-]*$/];

const toKebab = (name) =>
  name.replace(/([a-z])([A-Z])/g, (_, before, after) => `${before}-${after.toLowerCase()}`);
const isTextName = (name) => !CODE_LIST.test(name) && TEXT_NAME.test(toKebab(name).toLowerCase());

function nameOf(node) {
  if (node.type === 'Identifier' || node.type === 'JSXIdentifier') return node.name;
  if (node.type === 'Literal') return String(node.value);
  if (node.type === 'MemberExpression' && !node.computed) return node.property.name;
  return '';
}

/** Cú pháp CSS trọn vẹn: `calc(100dvh - 14rem)`, `(min-width: 48em)`. Thừa một chữ ở ngoài là không khớp. */
const CSS_VALUE =
  /^(calc\((?:[\s\d.+*/()-]|env\([a-z-]+\)|(?<=\d)(?:px|em|rem|vw|vh|dvh|dvw|%))+\)|\((min|max)-(width|height): [\d.]+(px|em)\))$/;
/** Cả chuỗi mẫu được xét một lần, mỗi giá trị chèn vào coi như một số đo. */
function isCssValue(node) {
  const text =
    node.type === 'TemplateLiteral'
      ? node.quasis.map((part) => part.value.raw).join('1px')
      : node.type === 'Literal'
        ? String(node.value)
        : '';
  return CSS_VALUE.test(text);
}

/** Nơi câu nhiều từ không phải chữ hiển thị: lỗi được ném ngay, CSS, danh sách mã, phép so. */
function isTechnicalPlace(node) {
  if (isCssValue(node)) return true;
  let child = node;
  for (let at = node.parent; at; child = at, at = at.parent) {
    switch (at.type) {
      case 'TemplateLiteral':
        if (isCssValue(at)) return true;
        break;
      case 'ConditionalExpression':
      case 'LogicalExpression':
      case 'JSXExpressionContainer':
      case 'TSAsExpression':
        break;
      case 'BinaryExpression':
        if (at.operator !== '+') return true;
        break;
      case 'NewExpression':
        return at.parent.type === 'ThrowStatement' && /Error$/.test(nameOf(at.callee));
      case 'Property':
        return (
          child === at.value && (CSS_NAME.test(nameOf(at.key)) || CODE_LIST.test(nameOf(at.key)))
        );
      case 'JSXAttribute':
        return CODE_LIST.test(nameOf(at.name));
      case 'AssignmentPattern':
        return isConstructorDefault(at);
      default:
        return false;
    }
  }
  return false;
}

/** `constructor(message = '…')` của lớp lỗi nội bộ: thông điệp cho lập trình viên, không hiện ra màn. */
const isConstructorDefault = (node) => node.parent.parent?.kind === 'constructor';

/** Mọi `return` của thân hàm, không vào hàm lồng bên trong. */
function returnsOf(node) {
  if (node === null || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(returnsOf);
  if (typeof node.type !== 'string' || /Function/.test(node.type)) return [];
  if (node.type === 'ReturnStatement') return node.argument === null ? [] : [node.argument];
  return Object.entries(node).flatMap(([key, child]) => (key === 'parent' ? [] : returnsOf(child)));
}

/**
 * Các chuỗi viết thẳng mà biểu thức có thể trả về. Đối số của lời gọi (trừ dấu nối của `join`) và vế so sánh
 * không phải giá trị trả về. */
function literalsOf(node) {
  switch (node?.type) {
    case 'Literal':
      return typeof node.value === 'string' ? [{ node, text: node.value }] : [];
    case 'TemplateLiteral':
      return [
        ...node.quasis.map((part) => ({ node: part, text: part.value.cooked ?? '' })),
        ...node.expressions.flatMap(literalsOf),
      ];
    case 'ConditionalExpression':
      return [node.consequent, node.alternate].flatMap(literalsOf);
    case 'LogicalExpression':
      return [node.left, node.right].flatMap(literalsOf);
    case 'BinaryExpression':
      return node.operator === '+' ? [node.left, node.right].flatMap(literalsOf) : [];
    case 'ArrayExpression':
      return node.elements.flatMap(literalsOf);
    case 'CallExpression':
      if (/Function/.test(node.callee.type)) return literalsOf(node.callee);
      return node.callee.type === 'MemberExpression' && nameOf(node.callee) === 'join'
        ? [node.callee.object, ...node.arguments].flatMap(literalsOf)
        : [];
    case 'JSXExpressionContainer':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
      return literalsOf(node.expression);
    case 'ArrowFunctionExpression':
    case 'FunctionExpression':
      return node.body.type === 'BlockStatement'
        ? returnsOf(node.body).flatMap(literalsOf)
        : literalsOf(node.body);
    default:
      return [];
  }
}

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: { hardcoded: 'Không viết cứng chữ hiển thị; dùng tệp ngôn ngữ i18n (W10).' },
  },
  create(context) {
    // Một chỗ viết cứng chỉ báo một lần, dù khớp nhiều cách nhận ra.
    const found = new Set();
    const add = ({ node }) => found.add(node);

    /** Nội dung JSX: chữ cái nào cũng là chữ hiển thị. */
    const checkContent = (value) =>
      literalsOf(value)
        .filter(({ text }) => LETTER.test(text))
        .forEach(add);
    const checkNamed = (name, value) => {
      // `render` của cột bảng trả thẳng nội dung ô.
      if (name === 'render') checkContent(value);
      if (!isTextName(name)) return;
      literalsOf(value)
        .filter(({ text }) => LETTER.test(text) && !TECHNICAL.some((form) => form.test(text)))
        .forEach(add);
    };
    const checkAnywhere = (node, text) => {
      if (VIETNAMESE.test(text.normalize('NFC')) || (PROSE.test(text) && !isTechnicalPlace(node))) {
        add({ node });
      }
    };

    return {
      JSXText: (node) => {
        if (LETTER.test(node.value)) add({ node });
      },
      ':matches(JSXElement, JSXFragment) > JSXExpressionContainer': checkContent,
      JSXAttribute: (node) => {
        const name = nameOf(node.name);
        // `Tabs` nhận mã của tab đang mở ở `defaultValue`, không phải chữ.
        const isTabCode = name === 'defaultValue' && nameOf(node.parent.name) === 'Tabs';
        if (name === 'render' || (isTextName(name) && !isTabCode)) checkContent(node.value);
      },
      Property: (node) => checkNamed(nameOf(node.key), node.value),
      VariableDeclarator: (node) => checkNamed(nameOf(node.id), node.init),
      AssignmentExpression: (node) => checkNamed(nameOf(node.left), node.right),
      AssignmentPattern: (node) => {
        if (!isConstructorDefault(node)) checkNamed(nameOf(node.left), node.right);
      },
      CallExpression: (node) => {
        const name = nameOf(node.callee);
        if (TEXT_SETTER.test(name)) node.arguments.forEach((value) => checkNamed(name, value));
      },
      Literal: (node) => {
        if (typeof node.value === 'string') checkAnywhere(node, node.value);
      },
      TemplateElement: (node) => checkAnywhere(node, node.value.cooked ?? ''),
      'Program:exit': () => {
        for (const node of found) context.report({ node, messageId: 'hardcoded' });
      },
    };
  },
};
