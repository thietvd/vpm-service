// Luật lint W10 (FR-M1-07): chữ hiển thị trong mã web phải lấy từ tệp ngôn ngữ.
//
// Luật tìm các nơi nhận chữ hiển thị (nội dung JSX, thuộc tính, trường, biến, lời gọi đặt thông báo) rồi duyệt
// mọi giá trị mà biểu thức ở đó có thể trả về. Chữ có dấu tiếng Việt thì chặn ở mọi vị trí.

const LETTER = /\p{L}/u;
const VIETNAMESE =
  /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/iu;
/** Tên nơi nhận chữ hiển thị, xét ở cuối tên: `label`, `submitLabel`, `emptyMessage`, `aria-label`. */
const TEXT_NAME =
  /(^|[a-z-])(label|title|message|placeholder|description|header|heading|text|caption|tooltip|help|hint|summary|notice|error|alt|content|default-value)$/;
/** Lời gọi đặt thông báo: `setErrorMessage('…')`. */
const TEXT_SETTER = /^(set|show)[A-Z]\w*$/;
/**
 * Mã màu, mã nghiệp vụ (`STALE_VERSION`), khóa ngôn ngữ và định danh (`mailbox:list.title`, `invalidDate`): một từ
 * liền, mở đầu bằng chữ thường. Chỉ miễn ở nơi nhận theo tên, không miễn trong nội dung JSX.
 */
const TECHNICAL = [/^#[0-9a-f]{3,8}$/i, /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/, /^[.:]?[a-z][\w:.-]*$/];

const toKebab = (name) =>
  name.replace(/([a-z])([A-Z])/g, (_, before, after) => `${before}-${after.toLowerCase()}`);
const isTextName = (name) => TEXT_NAME.test(toKebab(name).toLowerCase());

function nameOf(node) {
  if (node.type === 'Identifier' || node.type === 'JSXIdentifier') return node.name;
  if (node.type === 'Literal') return String(node.value);
  if (node.type === 'MemberExpression' && !node.computed) return node.property.name;
  return '';
}

/** Mọi `return` của thân hàm, không vào hàm lồng bên trong. */
function returnsOf(node) {
  if (node === null || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(returnsOf);
  if (typeof node.type !== 'string' || /Function/.test(node.type)) return [];
  if (node.type === 'ReturnStatement') return node.argument === null ? [] : [node.argument];
  return Object.entries(node).flatMap(([key, child]) => (key === 'parent' ? [] : returnsOf(child)));
}

/** Các chuỗi viết thẳng mà biểu thức có thể trả về. Đối số của lời gọi và vế so sánh không phải giá trị trả về. */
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
      if (!isTextName(name)) return;
      literalsOf(value)
        .filter(({ text }) => LETTER.test(text) && !TECHNICAL.some((form) => form.test(text)))
        .forEach(add);
    };
    const checkVietnamese = (node, text) => {
      if (VIETNAMESE.test(text.normalize('NFC'))) add({ node });
    };

    return {
      JSXText: (node) => {
        if (LETTER.test(node.value)) add({ node });
      },
      ':matches(JSXElement, JSXFragment) > JSXExpressionContainer': checkContent,
      JSXAttribute: (node) => checkNamed(nameOf(node.name), node.value),
      Property: (node) => checkNamed(nameOf(node.key), node.value),
      VariableDeclarator: (node) => checkNamed(nameOf(node.id), node.init),
      AssignmentExpression: (node) => checkNamed(nameOf(node.left), node.right),
      AssignmentPattern: (node) => {
        // `constructor(message = '…')` của lớp lỗi nội bộ: thông điệp cho lập trình viên, không hiện ra màn.
        if (node.parent.parent?.kind !== 'constructor') checkNamed(nameOf(node.left), node.right);
      },
      CallExpression: (node) => {
        const name = nameOf(node.callee);
        if (TEXT_SETTER.test(name)) node.arguments.forEach((value) => checkNamed(name, value));
      },
      Literal: (node) => {
        if (typeof node.value === 'string') checkVietnamese(node, node.value);
      },
      TemplateElement: (node) => checkVietnamese(node, node.value.cooked ?? ''),
      'Program:exit': () => {
        for (const node of found) context.report({ node, messageId: 'hardcoded' });
      },
    };
  },
};
