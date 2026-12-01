/** 极简 DOM 构造辅助。 */
type Attrs = {
  class?: string;
  text?: string;
  title?: string;
  type?: string;
  value?: string | number;
  placeholder?: string;
  min?: string | number;
  step?: string | number;
  hidden?: boolean;
  onclick?: (e: MouseEvent) => void;
  onchange?: (e: Event) => void;
};

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs.class) node.className = attrs.class;
  if (attrs.text != null) node.textContent = attrs.text;
  if (attrs.title) node.title = attrs.title;
  if (attrs.type && node instanceof HTMLInputElement) node.type = attrs.type;
  if (attrs.value != null && (node instanceof HTMLInputElement || node instanceof HTMLSelectElement)) {
    node.value = String(attrs.value);
  }
  if (attrs.placeholder && node instanceof HTMLInputElement) node.placeholder = attrs.placeholder;
  if (attrs.min != null && node instanceof HTMLInputElement) node.min = String(attrs.min);
  if (attrs.step != null && node instanceof HTMLInputElement) node.step = String(attrs.step);
  if (attrs.hidden) node.hidden = true;
  if (attrs.onclick) node.addEventListener('click', attrs.onclick as EventListener);
  if (attrs.onchange) node.addEventListener('change', attrs.onchange as EventListener);
  node.append(...children);
  return node;
}

export function mustGet<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`缺少元素 #${id}`);
  return node as T;
}
