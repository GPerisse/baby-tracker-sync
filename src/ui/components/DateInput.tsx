import React from 'react';
import { TextInput, type TextInputProps } from 'react-native';
import { dateInputToKey, formatDateInput } from '@/features/time/timezone';

export function DateInput({ value = '', onChangeText, ...props }: TextInputProps) {
  return (
    <TextInput
      {...props}
      value={formatDateInput(value)}
      onChangeText={(text) => onChangeText?.(dateInputToKey(text))}
      placeholder={props.placeholder ?? 'DD/MM/AAAA'}
    />
  );
}
