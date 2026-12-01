import type { Brand } from '@shared/types';

export function BrandMark({ brand, size = 24 }: { brand: Pick<Brand, 'logo' | 'name' | 'colors'>; size?: number }) {
  const logo = brand.logo ?? brand.name.slice(0, 2).toUpperCase();
  if (/^(\/|https?:|data:)/.test(logo)) {
    return <img src={logo} alt="" width={size} height={size} className="rounded-[5px] object-cover" />;
  }
  return (
    <span
      className="grid shrink-0 place-items-center rounded-[5px] font-bold"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.4,
        background: brand.colors?.primary ?? '#f5a623',
        color: brand.colors?.accent ?? '#1b1f24',
      }}
    >
      {logo.slice(0, 3)}
    </span>
  );
}
