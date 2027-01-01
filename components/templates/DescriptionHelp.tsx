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

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={ariaLabel ?? label}
      className="text-sm font-medium text-hydrate underline-offset-4 hover:underline"
    >
      {label}
    </a>
  );
}
