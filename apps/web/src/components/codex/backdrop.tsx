/**
 * The land's observatory behind the whole page: one fixed, darkened layer with
 * a vignette (`.backdrop` in `app/codex.css`). Which painting it shows is the
 * theme's `--backdrop-art`, so switching land is a repaint, and a land whose
 * art has not landed shows its gradient instead. Nothing ever reads on it.
 */
export function Backdrop() {
  return <div aria-hidden className="backdrop" data-testid="backdrop" />;
}
