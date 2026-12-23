// Package ipinfo resolves current proxy exit IP and geolocation metadata through a core HTTP proxy.
package ipinfo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"

	"hoprism/internal/contract"
	"hoprism/internal/platform/probehttp"
	"hoprism/internal/platform/problem"
)

const (
	connectTimeout  = 4 * time.Second
	providerTimeout = 5 * time.Second
	maxBodyBytes    = 64 << 10
)

var workerPool = probehttp.NewWorkerPool(4)

// Provider describes a single upstream GeoIP endpoint and its response parser.
type Provider struct {
	Name  string
	URL   string
	Parse func([]byte) (contract.IpInfo, error)
}

// TryAcquireWorker claims one of the bounded exit-IP lookup worker slots.
func TryAcquireWorker() bool { return workerPool.TryAcquire() }

// ReleaseWorker returns a claimed exit-IP lookup worker slot.
func ReleaseWorker() { workerPool.Release() }

var defaultProviders = []Provider{
	{Name: "ip.sb", URL: "https://api.ip.sb/geoip", Parse: parseIPSb},
	{Name: "ipwho.is", URL: "https://ipwho.is/", Parse: parseIPWhois},
	{Name: "ipapi.is", URL: "https://api.ipapi.is/", Parse: parseIPApiIs},
	{Name: "geojs.io", URL: "https://get.geojs.io/v1/ip/geo.json", Parse: parseGeoJS},
	{Name: "skk.moe", URL: "https://ip.api.skk.moe/cf-geoip", Parse: parseSKKMoe},
	{Name: "ipapi.co", URL: "https://ipapi.co/json/", Parse: parseIPApiCo},
}

type flexFloat struct {
	value *float32
}

func (f *flexFloat) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" || trimmed == "null" {
		f.value = nil
		return nil
	}
	var number float64
	if trimmed[0] == '"' {
		var text string
		if err := json.Unmarshal(data, &text); err != nil {
			return err
		}
		text = strings.TrimSpace(text)
		if text == "" {
			f.value = nil
			return nil
		}
		parsed, err := strconv.ParseFloat(text, 64)
		if err != nil {
			return err
		}
		number = parsed
	} else {
		if err := json.Unmarshal(data, &number); err != nil {
			return err
		}
	}
	if math.IsNaN(number) || math.IsInf(number, 0) {
		f.value = nil
		return nil
	}
	converted := float32(number)
	f.value = &converted
	return nil
}

type flexASN struct {
	value int
}

func (a *flexASN) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" || trimmed == "null" {
		a.value = 0
		return nil
	}
	if trimmed[0] == '"' {
		var text string
		if err := json.Unmarshal(data, &text); err != nil {
			return err
		}
		text = strings.TrimSpace(text)
		if text == "" {
			a.value = 0
			return nil
		}
		text = strings.TrimPrefix(strings.ToUpper(text), "AS")
		parsed, err := strconv.Atoi(text)
		if err != nil {
			return err
		}
		a.value = parsed
		return nil
	}
	var number int
	if err := json.Unmarshal(data, &number); err != nil {
		return err
	}
	a.value = number
	return nil
}

func optString(value string) *string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func firstNonEmpty(values ...string) *string {
	for _, value := range values {
		if ptr := optString(value); ptr != nil {
			return ptr
		}
	}
	return nil
}

func optASN(asn int) *int {
	if asn <= 0 {
		return nil
	}
	return &asn
}

func isTwoASCIIUpper(value string) bool {
	if len(value) != 2 {
		return false
	}
	return value[0] >= 'A' && value[0] <= 'Z' && value[1] >= 'A' && value[1] <= 'Z'
}

func normalize(info contract.IpInfo) (contract.IpInfo, error) {
	addr, err := netip.ParseAddr(strings.TrimSpace(info.Ip))
	if err != nil {
		return contract.IpInfo{}, problem.NewLocalizedError("IPINFO_INVALID_ADDRESS", "", "上游未返回有效的 IP 地址", "The upstream service returned an invalid IP address.")
	}
	info.Ip = addr.String()

	if info.CountryCode != nil {
		code := strings.ToUpper(strings.TrimSpace(*info.CountryCode))
		if isTwoASCIIUpper(code) {
			info.CountryCode = &code
		} else {
			info.CountryCode = nil
		}
	}
	for _, field := range []*string{
		info.Country,
		info.Region,
		info.City,
		info.Organization,
		info.AsnOrganization,
		info.Timezone,
	} {
		if field != nil {
			*field = strings.TrimSpace(*field)
		}
	}
	if info.Country != nil && *info.Country == "" {
		info.Country = nil
	}
	if info.Region != nil && *info.Region == "" {
		info.Region = nil
	}
	if info.City != nil && *info.City == "" {
		info.City = nil
	}
	if info.Organization != nil && *info.Organization == "" {
		info.Organization = nil
	}
	if info.AsnOrganization != nil && *info.AsnOrganization == "" {
		info.AsnOrganization = nil
	}
	if info.Timezone != nil && *info.Timezone == "" {
		info.Timezone = nil
	}
	if info.Asn != nil && *info.Asn <= 0 {
		info.Asn = nil
	}
	return info, nil
}

func parseIPSb(raw []byte) (contract.IpInfo, error) {
	var payload struct {
		IP              string    `json:"ip"`
		CountryCode     string    `json:"country_code"`
		Country         string    `json:"country"`
		Region          string    `json:"region"`
		City            string    `json:"city"`
		Organization    string    `json:"organization"`
		ISP             string    `json:"isp"`
		ASN             flexASN   `json:"asn"`
		ASNOrganization string    `json:"asn_organization"`
		Longitude       flexFloat `json:"longitude"`
		Latitude        flexFloat `json:"latitude"`
		Timezone        string    `json:"timezone"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return contract.IpInfo{}, err
	}
	return normalize(contract.IpInfo{
		Ip:              payload.IP,
		CountryCode:     optString(payload.CountryCode),
		Country:         optString(payload.Country),
		Region:          optString(payload.Region),
		City:            optString(payload.City),
		Organization:    firstNonEmpty(payload.Organization, payload.ISP),
		Asn:             optASN(payload.ASN.value),
		AsnOrganization: firstNonEmpty(payload.ASNOrganization, payload.Organization, payload.ISP),
		Longitude:       payload.Longitude.value,
		Latitude:        payload.Latitude.value,
		Timezone:        optString(payload.Timezone),
	})
}

func parseIPWhois(raw []byte) (contract.IpInfo, error) {
	var payload struct {
		Success     *bool     `json:"success"`
		Message     string    `json:"message"`
		IP          string    `json:"ip"`
		CountryCode string    `json:"country_code"`
		Country     string    `json:"country"`
		Region      string    `json:"region"`
		City        string    `json:"city"`
		Longitude   flexFloat `json:"longitude"`
		Latitude    flexFloat `json:"latitude"`
		Connection  struct {
			ASN flexASN `json:"asn"`
			Org string  `json:"org"`
			ISP string  `json:"isp"`
		} `json:"connection"`
		Timezone struct {
			ID string `json:"id"`
		} `json:"timezone"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return contract.IpInfo{}, err
	}
	if payload.Success != nil && !*payload.Success {
		if payload.Message != "" {
			return contract.IpInfo{}, errors.New(payload.Message)
		}
		return contract.IpInfo{}, errors.New("ipwho.is returned failure")
	}
	return normalize(contract.IpInfo{
		Ip:              payload.IP,
		CountryCode:     optString(payload.CountryCode),
		Country:         optString(payload.Country),
		Region:          optString(payload.Region),
		City:            optString(payload.City),
		Organization:    firstNonEmpty(payload.Connection.Org, payload.Connection.ISP),
		Asn:             optASN(payload.Connection.ASN.value),
		AsnOrganization: firstNonEmpty(payload.Connection.ISP, payload.Connection.Org),
		Longitude:       payload.Longitude.value,
		Latitude:        payload.Latitude.value,
		Timezone:        optString(payload.Timezone.ID),
	})
}

func parseIPApiIs(raw []byte) (contract.IpInfo, error) {
	var payload struct {
		IP      string `json:"ip"`
		Company struct {
			Name string `json:"name"`
		} `json:"company"`
		ASN struct {
			ASN flexASN `json:"asn"`
			Org string  `json:"org"`
		} `json:"asn"`
		Location struct {
			CountryCode string    `json:"country_code"`
			Country     string    `json:"country"`
			State       string    `json:"state"`
			City        string    `json:"city"`
			Longitude   flexFloat `json:"longitude"`
			Latitude    flexFloat `json:"latitude"`
			Timezone    string    `json:"timezone"`
		} `json:"location"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return contract.IpInfo{}, err
	}
	return normalize(contract.IpInfo{
		Ip:              payload.IP,
		CountryCode:     optString(payload.Location.CountryCode),
		Country:         optString(payload.Location.Country),
		Region:          optString(payload.Location.State),
		City:            optString(payload.Location.City),
		Organization:    firstNonEmpty(payload.ASN.Org, payload.Company.Name),
		Asn:             optASN(payload.ASN.ASN.value),
		AsnOrganization: firstNonEmpty(payload.ASN.Org, payload.Company.Name),
		Longitude:       payload.Location.Longitude.value,
		Latitude:        payload.Location.Latitude.value,
		Timezone:        optString(payload.Location.Timezone),
	})
}

func parseGeoJS(raw []byte) (contract.IpInfo, error) {
	var payload struct {
		IP               string    `json:"ip"`
		CountryCode      string    `json:"country_code"`
		Country          string    `json:"country"`
		Region           string    `json:"region"`
		City             string    `json:"city"`
		OrganizationName string    `json:"organization_name"`
		ASN              flexASN   `json:"asn"`
		Longitude        flexFloat `json:"longitude"`
		Latitude         flexFloat `json:"latitude"`
		Timezone         string    `json:"timezone"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return contract.IpInfo{}, err
	}
	return normalize(contract.IpInfo{
		Ip:              payload.IP,
		CountryCode:     optString(payload.CountryCode),
		Country:         optString(payload.Country),
		Region:          optString(payload.Region),
		City:            optString(payload.City),
		Organization:    optString(payload.OrganizationName),
		Asn:             optASN(payload.ASN.value),
		AsnOrganization: optString(payload.OrganizationName),
		Longitude:       payload.Longitude.value,
		Latitude:        payload.Latitude.value,
		Timezone:        optString(payload.Timezone),
	})
}

func parseSKKMoe(raw []byte) (contract.IpInfo, error) {
	var payload struct {
		IP        string    `json:"ip"`
		Country   string    `json:"country"`
		Region    string    `json:"region"`
		City      string    `json:"city"`
		ASOrg     string    `json:"asOrg"`
		ASN       flexASN   `json:"asn"`
		Longitude flexFloat `json:"longitude"`
		Latitude  flexFloat `json:"latitude"`
		Timezone  string    `json:"timezone"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return contract.IpInfo{}, err
	}
	return normalize(contract.IpInfo{
		Ip:              payload.IP,
		CountryCode:     optString(payload.Country),
		Country:         optString(payload.Country),
		Region:          optString(payload.Region),
		City:            optString(payload.City),
		Organization:    optString(payload.ASOrg),
		Asn:             optASN(payload.ASN.value),
		AsnOrganization: optString(payload.ASOrg),
		Longitude:       payload.Longitude.value,
		Latitude:        payload.Latitude.value,
		Timezone:        optString(payload.Timezone),
	})
}

func parseIPApiCo(raw []byte) (contract.IpInfo, error) {
	var payload struct {
		Error       bool      `json:"error"`
		Reason      string    `json:"reason"`
		IP          string    `json:"ip"`
		CountryCode string    `json:"country_code"`
		CountryName string    `json:"country_name"`
		Region      string    `json:"region"`
		City        string    `json:"city"`
		Org         string    `json:"org"`
		ASN         flexASN   `json:"asn"`
		Longitude   flexFloat `json:"longitude"`
		Latitude    flexFloat `json:"latitude"`
		Timezone    string    `json:"timezone"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return contract.IpInfo{}, err
	}
	if payload.Error {
		if payload.Reason != "" {
			return contract.IpInfo{}, errors.New(payload.Reason)
		}
		return contract.IpInfo{}, errors.New("ipapi.co returned error")
	}
	return normalize(contract.IpInfo{
		Ip:              payload.IP,
		CountryCode:     optString(payload.CountryCode),
		Country:         optString(payload.CountryName),
		Region:          optString(payload.Region),
		City:            optString(payload.City),
		Organization:    optString(payload.Org),
		Asn:             optASN(payload.ASN.value),
		AsnOrganization: optString(payload.Org),
		Longitude:       payload.Longitude.value,
		Latitude:        payload.Latitude.value,
		Timezone:        optString(payload.Timezone),
	})
}

func newClient(proxyURL *url.URL) (*http.Client, func()) {
	transport := probehttp.NewHTTP1Transport(proxyURL, connectTimeout)
	transport.DisableKeepAlives = true
	client := &http.Client{
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > 1 {
				return errors.New("too many redirects")
			}
			prev := via[0].URL
			if req.URL.Scheme != prev.Scheme || !strings.EqualFold(req.URL.Host, prev.Host) {
				return errors.New("cross-origin redirect blocked")
			}
			return nil
		},
	}
	return client, transport.CloseIdleConnections
}

func isProxyDialError(err error) bool {
	if errors.Is(err, syscall.ECONNREFUSED) {
		return true
	}
	var opErr *net.OpError
	return errors.As(err, &opErr) && opErr.Op == "dial"
}

func queryProvider(ctx context.Context, client *http.Client, provider Provider) (contract.IpInfo, error) {
	reqCtx, cancel := context.WithTimeout(ctx, providerTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, provider.URL, nil)
	if err != nil {
		return contract.IpInfo{}, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Cache-Control", "no-cache")
	req.Header.Set("User-Agent", probehttp.DefaultUserAgent)

	resp, err := client.Do(req)
	if err != nil {
		return contract.IpInfo{}, err
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		return contract.IpInfo{}, fmt.Errorf("%s: HTTP %d", provider.Name, resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBodyBytes+1))
	if err != nil {
		return contract.IpInfo{}, err
	}
	if len(body) > maxBodyBytes {
		return contract.IpInfo{}, fmt.Errorf("%s: response too large", provider.Name)
	}
	return provider.Parse(body)
}

// Fetch resolves exit IP and geolocation through proxyURL using the default GeoIP providers.
func Fetch(ctx context.Context, proxyURL *url.URL) (contract.IpInfo, error) {
	return FetchWithProviders(ctx, proxyURL, defaultProviders)
}

// FetchWithProviders resolves exit IP and geolocation through proxyURL, failing over across providers.
func FetchWithProviders(ctx context.Context, proxyURL *url.URL, providers []Provider) (contract.IpInfo, error) {
	if proxyURL == nil {
		return contract.IpInfo{}, problem.NewLocalizedError("IPINFO_NO_PROXY", "", "缺少可用的代理地址", "No usable proxy address available.")
	}
	if len(providers) == 0 {
		return contract.IpInfo{}, problem.NewLocalizedError("IPINFO_NO_PROVIDERS", "", "未配置出口 IP 查询服务", "No egress IP lookup providers configured.")
	}
	client, cleanup := newClient(proxyURL)
	defer cleanup()

	for _, provider := range providers {
		if err := ctx.Err(); err != nil {
			return contract.IpInfo{}, err
		}
		info, err := queryProvider(ctx, client, provider)
		if err == nil {
			return info, nil
		}
		if ctx.Err() != nil {
			return contract.IpInfo{}, ctx.Err()
		}
		if isProxyDialError(err) {
			return contract.IpInfo{}, problem.NewLocalizedError("IPINFO_PROXY_UNREACHABLE", "", "无法连接内核代理端口，请确认代理端口已启用", "Unable to connect to the core proxy port; verify the proxy port is enabled.")
		}
	}
	return contract.IpInfo{}, problem.NewLocalizedError("IPINFO_UNAVAILABLE", "", "出口 IP 查询服务暂时不可用，请稍后重试", "Egress IP lookup service is temporarily unavailable; please retry later.")
}
