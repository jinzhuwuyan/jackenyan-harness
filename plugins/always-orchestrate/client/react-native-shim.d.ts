declare module "react-native" {
  import type { ComponentType, ReactNode } from "react";

  export type StyleProp<T> = T | readonly T[] | null | undefined | false;
  export type ViewStyle = Record<string, unknown>;
  export type TextStyle = Record<string, unknown>;
  export type ScrollView = unknown;
  export type ScrollViewProps = Record<string, unknown>;
  export type FlatList<Item = unknown> = unknown;
  export type FlatListProps<Item = unknown> = Record<string, unknown> & { data?: readonly Item[] | null };
  export type TextInput = unknown;
  export interface TextInputProps {
    value?: string;
    onChangeText?: (text: string) => void;
    placeholder?: string;
    placeholderTextColor?: string;
    multiline?: boolean;
    style?: StyleProp<TextStyle>;
  }
  export interface ViewProps {
    style?: StyleProp<ViewStyle>;
    children?: ReactNode;
  }
  export interface TextProps {
    style?: StyleProp<TextStyle>;
    children?: ReactNode;
  }
  export interface PressableProps {
    accessibilityRole?: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress?: () => void | Promise<void>;
    style?: StyleProp<ViewStyle>;
    children?: ReactNode;
  }

  export const View: ComponentType<ViewProps>;
  export const Text: ComponentType<TextProps>;
  export const Pressable: ComponentType<PressableProps>;
}
