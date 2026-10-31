from functools import lru_cache
from datetime import date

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


def calendar_exclusions(schedule):
    days = set(schedule.get("excludeDates", []))
    for period in schedule.get("excludeRanges", []):
        start, end = date.fromisoformat(period["start"]), date.fromisoformat(period["end"])
        if not 0 <= (end - start).days < 366:
            raise ValueError("제외 기간은 시작일부터 종료일까지 최대 366일이어야 합니다.")
        days.update(date.fromordinal(ordinal).isoformat() for ordinal in range(start.toordinal(), end.toordinal() + 1))
        if len(days) > 366:
            raise ValueError("개별 날짜와 기간을 합친 제외 날짜는 최대 366일입니다.")
    return days


def excluded_day(schedule, day):
    value = day.isoformat()
    if value in schedule.get("excludeDates", []) or any(period["start"] <= value <= period["end"] for period in schedule.get("excludeRanges", [])):
        return True
    calendar = schedule.get("holidayCalendar")
    return bool(calendar and day in holiday_dates(calendar["country"], calendar["subdivision"], calendar["observed"], day.year))
