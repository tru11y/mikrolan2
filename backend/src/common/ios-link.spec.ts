import { iosDistributionLink } from './ios-link';

describe('iosDistributionLink', () => {
  it('accepte un lien TestFlight et un lien App Store en HTTPS', () => {
    expect(iosDistributionLink('https://testflight.apple.com/join/abc')).toBe('https://testflight.apple.com/join/abc');
    expect(iosDistributionLink('https://apps.apple.com/app/id123')).toBe('https://apps.apple.com/app/id123');
    expect(iosDistributionLink('  https://testflight.apple.com/join/x  ')).toBe('https://testflight.apple.com/join/x');
  });

  it('rejette un hôte non Apple, le HTTP, et une valeur vide ou invalide', () => {
    expect(iosDistributionLink('https://evil.example.com/join/abc')).toBeNull();
    expect(iosDistributionLink('http://testflight.apple.com/join/abc')).toBeNull();
    expect(iosDistributionLink('javascript:alert(1)')).toBeNull();
    expect(iosDistributionLink('pas une url')).toBeNull();
    expect(iosDistributionLink('')).toBeNull();
    expect(iosDistributionLink(null)).toBeNull();
    expect(iosDistributionLink(undefined)).toBeNull();
  });
});
