/** The page is dark in every theme. tokens.css reads the attribute. */
export default function PricingLayout({ children }: { children: React.ReactNode }) {
  return <div data-theme="dark">{children}</div>;
}
