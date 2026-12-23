import { createContext, useContext } from "react";

export {
  cleanFieldLabel,
  describeControlValidity,
  type FormControlElement,
  isControlEmpty,
  mergeDescribedBy,
  validateControl,
} from "./form-validation-core";

export type FormValidationContextValue = {
  errors: Record<string, string>;
  formError: Error | null;
  validate: () => boolean;
  clearFieldError: (fieldId: string) => void;
};

export const FormValidationContext = createContext<FormValidationContextValue | null>(null);

export function useFormValidation(): FormValidationContextValue | null {
  return useContext(FormValidationContext);
}

export type FieldControlContextValue = {
  fieldId: string;
  controlId: string;
  invalid: boolean;
  errorId?: string;
  hintId?: string;
  registerId: (id: string | undefined) => void;
};

export const FieldControlContext = createContext<FieldControlContextValue | null>(null);

export function useFieldControl(): FieldControlContextValue | null {
  return useContext(FieldControlContext);
}
