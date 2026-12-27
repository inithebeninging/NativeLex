/** Avoids a circular import between main.ts (the router) and each view module: views call
 * render() to request a full re-render; main.ts registers the actual implementation once at
 * boot via setRenderFn(). */
let impl: () => void = () => undefined;

export function setRenderFn(fn: () => void): void {
  impl = fn;
}

export function render(): void {
  impl();
}
