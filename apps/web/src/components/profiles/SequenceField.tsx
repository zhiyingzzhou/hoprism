import { type ReactNode, useId } from "react";

export function SequenceField({
  label,
  children,
}: {
  label: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="sequence-field">
      <label id={`${id}-label`} htmlFor={id} className="text-sm font-medium text-foreground">
        {label}
      </label>
      {children(id)}
    </div>
  );
}
