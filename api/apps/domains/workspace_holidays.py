from functools import lru_cache

try:
    from holidays import country_holidays, list_supported_countries
except ImportError:
    country_holidays = None
    list_supported_countries = None


def holiday_calendars():
    return {"available": list_supported_countries is not None,
            "countries": list_supported_countries(include_aliases=False) if list_supported_countries else {}}


def holiday_calendar(value):
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) != {"country", "subdivision", "observed"}:
        raise ValueError("공휴일 국가·지역·대체공휴일 설정을 확인해주세요.")
    if list_supported_countries is None:
        raise ValueError("공휴일 데이터를 사용할 수 없습니다. 의존성을 포함한 앱 환경이 필요합니다.")
    country, subdivision = value["country"], value["subdivision"]
    if not isinstance(country, str) or len(country) != 2 or subdivision is not None and (not isinstance(subdivision, str) or len(subdivision) > 30) or type(value["observed"]) is not bool:
        raise ValueError("공휴일 국가·지역·대체공휴일 설정을 확인해주세요.")
    supported = list_supported_countries(include_aliases=False)
    if country not in supported or subdivision is not None and subdivision not in supported[country]:
        raise ValueError("지원하는 공휴일 국가와 지역을 선택해주세요.")
    return dict(value)


@lru_cache(maxsize=128)
def holiday_dates(country, subdivision, observed, year):
    if country_holidays is None:
        raise ValueError("공휴일 데이터가 없어 예약을 계산할 수 없습니다.")
    return frozenset(country_holidays(country, subdiv=subdivision, observed=observed, years=year))


def excluded_day(schedule, day):
    if day.isoformat() in schedule.get("excludeDates", []):
        return True
    calendar = schedule.get("holidayCalendar")
    return bool(calendar and day in holiday_dates(calendar["country"], calendar["subdivision"], calendar["observed"], day.year))
