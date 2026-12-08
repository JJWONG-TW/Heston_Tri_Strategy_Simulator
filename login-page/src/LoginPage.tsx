import { useRef, type FormEvent } from 'react';
import { FluidGlassBackground } from './fluid-glass';

const params = new URLSearchParams(window.location.search);
// Demo/debug switches: ?seed=42 fixes the composition, ?swgl allows software WebGL (headless browsers).
const seedParam = params.get('seed');
const demoSeed = seedParam !== null && Number.isFinite(Number(seedParam)) ? Number(seedParam) : undefined;
const allowSoftwareGL = params.has('swgl');

export function LoginPage() {
  const logoRef = useRef<HTMLAnchorElement>(null);
  const footerRef = useRef<HTMLElement>(null);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
  };

  return (
    <>
      <FluidGlassBackground
        strips={12}
        fps={30}
        logoRef={logoRef}
        footerRef={footerRef}
        seed={demoSeed}
        allowSoftwareRendering={allowSoftwareGL}
      />

      <div className="page">
        <header className="page__header">
          <a ref={logoRef} className="brand" href="/" aria-label="Heston Tri-Strategy Simulator 首頁">
            <svg className="brand__mark" viewBox="0 0 32 32" aria-hidden="true">
              <path d="M5 26 L5 6 M27 26 L27 6 M5 16 C11 9, 15 23, 21 13 S27 16, 27 16" />
            </svg>
            <span className="brand__text">
              <strong>Heston</strong>
              <span>Tri-Strategy Simulator</span>
            </span>
          </a>
        </header>

        <main className="page__main">
          <form className="card" onSubmit={onSubmit} noValidate>
            <h1 className="card__title">登入您的帳戶</h1>
            <p className="card__subtitle">繼續使用三策略情境模擬與回測</p>

            <label className="field">
              <span className="field__label">電子郵件</span>
              <input type="email" name="email" autoComplete="email" placeholder="name@company.com" required />
            </label>

            <label className="field">
              <span className="field__label">密碼</span>
              <input type="password" name="password" autoComplete="current-password" placeholder="••••••••" required />
            </label>

            <div className="card__row">
              <label className="check">
                <input type="checkbox" name="remember" />
                <span>記住我</span>
              </label>
              <a className="link" href="#forgot">忘記密碼？</a>
            </div>

            <button className="button" type="submit">登入</button>

            <p className="card__foot">
              還沒有帳戶？<a className="link" href="#signup">申請試用</a>
            </p>
          </form>
        </main>

        <footer ref={footerRef} className="page__footer">
          <p className="tagline">以 Heston 隨機波動率模型驅動的三策略情境模擬平台</p>
          <p className="legal">
            © 2026 Heston Tri-Strategy Simulator · <a href="#privacy">隱私權政策</a> · <a href="#terms">服務條款</a>
          </p>
        </footer>
      </div>
    </>
  );
}
