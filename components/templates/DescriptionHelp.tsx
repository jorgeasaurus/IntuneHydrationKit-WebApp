interface DescriptionHelpProps {
  href?: string;
  label?: string;
  ariaLabel?: string;
}

/** External help link shown next to a short catalog or wizard description. */
export function DescriptionHelp({
  href,
  label = "Learn more",
  ariaLabel,
}: DescriptionHelpProps) {
  if (!href) return null;

  const external = href.startsWith("http://") || href.startsWith("https://");

  return (
    <a
      href={href}
      target={external ? "_blank" : undefined}
      rel={external ? "noopener noreferrer" : undefined}
      aria-label={ariaLabel ?? label}
      className="text-sm font-medium text-hydrate underline-offset-4 hover:underline"
    >
      {label}
    </a>
  );
}
