interface DescriptionHelpProps {
  href?: string;
  label?: string;
}

/** External details link shown next to a short catalog or wizard description. */
export function DescriptionHelp({ href, label = "Details" }: DescriptionHelpProps) {
  if (!href) return null;

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-sm font-medium text-hydrate underline-offset-4 hover:underline"
    >
      {label}
    </a>
  );
}
