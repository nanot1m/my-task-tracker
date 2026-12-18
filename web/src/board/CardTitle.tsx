export function CardTitle({ title }: { title: string }) {
  const match = /^\[(P[012])\]\s*/.exec(title);
  if (!match) return title;

  return <>
    <span className={`priority ${match[1]}`}><span className="sr-only">Priority </span>{match[1]}</span>{" "}
    {title.slice(match[0].length)}
  </>;
}
