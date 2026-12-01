import { Link, type Href } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { cloneElement, isValidElement, type ComponentProps } from 'react';
import { Platform } from 'react-native';

type Props = Omit<ComponentProps<typeof Link>, 'href'> & { href: string };

export function ExternalLink({ children, target = '_blank', rel = 'noopener noreferrer', ...props }: Props) {
  // React Native Web's Pressable reads anchor attributes from hrefAttrs.
  const linkedChild = Platform.OS === 'web' && props.asChild && isValidElement<{ hrefAttrs?: { target: typeof target; rel: string } }>(children)
    ? cloneElement(children, { hrefAttrs: { target, rel } })
    : children;

  return (
    <Link
      target={target}
      rel={rel}
      {...props}
      href={props.href as Href}
      onPress={(e) => {
        if (Platform.OS !== 'web') {
          // Prevent the default behavior of linking to the default browser on native.
          e.preventDefault();
          // Open the link in an in-app browser.
          WebBrowser.openBrowserAsync(props.href);
        }
      }}>
      {linkedChild}
    </Link>
  );
}
