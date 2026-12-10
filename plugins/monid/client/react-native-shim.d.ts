declare module "react-native" {
  import type { ComponentType, ReactNode } from "react";

  type AnyValue = unknown;
  type VoidResult = void;

  export type StyleProp<T> = T | readonly T[] | null | undefined | false;
  export type ViewStyle = Record<string, AnyValue>;
  export type TextStyle = Record<string, AnyValue>;
  export type ScrollView = AnyValue;
  export interface ScrollViewProps {
    style?: StyleProp<ViewStyle>;
    contentContainerStyle?: StyleProp<ViewStyle>;
    keyboardShouldPersistTaps?: "always" | "never" | "handled" | boolean;
    showsVerticalScrollIndicator?: boolean;
    showsHorizontalScrollIndicator?: boolean;
    horizontal?: boolean;
    children?: ReactNode;
  }
  export type FlatList<Item = AnyValue> = AnyValue;
  export type FlatListProps<Item = AnyValue> = Record<string, AnyValue> & {
    data?: readonly Item[] | null;
  };
  export type TextInput = AnyValue;
  export interface TextInputProps {
    value?: string;
    onChangeText?: (text: string) => VoidResult;
    placeholder?: string;
    placeholderTextColor?: string;
    multiline?: boolean;
    secureTextEntry?: boolean;
    style?: StyleProp<TextStyle>;
  }
  export interface ViewProps {
    style?: StyleProp<ViewStyle>;
    children?: ReactNode;
  }
  export interface TextProps {
    style?: StyleProp<TextStyle>;
    selectable?: boolean;
    numberOfLines?: number;
    children?: ReactNode;
  }
  export interface PressableProps {
    accessibilityRole?: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress?: () => VoidResult | Promise<VoidResult>;
    style?: StyleProp<ViewStyle>;
    children?: ReactNode;
  }

  export const View: ComponentType<ViewProps>;
  export const Text: ComponentType<TextProps>;
  export const Pressable: ComponentType<PressableProps>;
}
