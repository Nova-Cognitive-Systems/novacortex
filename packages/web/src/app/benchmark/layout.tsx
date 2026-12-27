/** The page is dark in every theme. tokens.css reads the attribute. */
export default function BenchmarkLayout({ children }: { children: React.ReactNode }) {
  return <div data-theme="dark">{children}</div>;
}
